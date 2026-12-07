/* ============================================
   WORKER CLOUDFLARE – Paiement Mollie
   Le Sans Gluten de Christine

   Routes :
   - POST /create-payment  : crée le paiement Mollie, renvoie l'URL de paiement
   - POST /webhook         : appelé par Mollie quand le statut change
   - GET  /status?id=tr_x  : statut d'un paiement (page de remerciement)

   Variable secrète requise : MOLLIE_API_KEY (test_... puis live_...)
   ============================================ */

const SHIPPING_THRESHOLD = 30;
const SHIPPING_COST = 4.9;
const COUNTRIES = { "Belgique": "BE", "France": "FR" };
const LOCALES = { BE: "fr_BE", FR: "fr_FR" };

// Sites autorisés à appeler ce Worker (et pages de retour autorisées)
const ALLOWED_SITES = [
  "https://lesansglutendechristine.be/",
  "https://www.lesansglutendechristine.be/",
  "https://lipe74.github.io/christine/"
];

function allowedOrigin(origin) {
  return ALLOWED_SITES.map(u => new URL(u).origin).includes(origin) ? origin : null;
}

function cors(request) {
  const origin = allowedOrigin(request.headers.get("Origin") || "");
  return {
    "Access-Control-Allow-Origin": origin || ALLOWED_SITES[0].replace(/\/$/, ""),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}

function json(request, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...cors(request) }
  });
}

async function mollie(env, path, options = {}) {
  const res = await fetch("https://api.mollie.com/v2" + path, {
    ...options,
    headers: {
      "Authorization": "Bearer " + env.MOLLIE_API_KEY,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || data.title || "Erreur Mollie");
  return data;
}

async function createPayment(request, env) {
  if (allowedOrigin(request.headers.get("Origin") || "") === null) {
    return json(request, { error: "Origine non autorisée" }, 403);
  }

  let body;
  try { body = await request.json(); } catch (e) { return json(request, { error: "Requête invalide" }, 400); }
  const { items, address, returnUrl } = body || {};

  // Page de retour : doit appartenir à un site autorisé
  const base = ALLOWED_SITES.find(u => typeof returnUrl === "string" && returnUrl.startsWith(u));
  if (!base) return json(request, { error: "URL de retour non autorisée" }, 400);

  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    return json(request, { error: "Panier vide ou invalide" }, 400);
  }
  const countryCode = address && COUNTRIES[address.country];
  const required = ["name", "email", "street", "postal", "city"];
  if (!countryCode || required.some(k => !address[k] || String(address[k]).length > 150)) {
    return json(request, { error: "Adresse incomplète" }, 400);
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address.email)) {
    return json(request, { error: "Email invalide" }, 400);
  }

  // Prix recalculés côté serveur depuis le catalogue du site
  const catalogRes = await fetch(base + "data/products.json", { cf: { cacheTtl: 60 } });
  if (!catalogRes.ok) return json(request, { error: "Catalogue indisponible" }, 502);
  const catalog = await catalogRes.json();

  let subtotal = 0;
  const lines = [];
  for (const item of items) {
    const qty = Number(item.qty);
    const product = catalog.find(p => p.id === item.id);
    if (!product || !Number.isInteger(qty) || qty < 1 || qty > 50) {
      return json(request, { error: "Produit invalide" }, 400);
    }
    if (!product.stock) return json(request, { error: product.name + " est en rupture de stock" }, 400);
    subtotal += product.price * qty;
    lines.push(qty + "x " + product.name);
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const shipping = subtotal >= SHIPPING_THRESHOLD ? 0 : SHIPPING_COST;
  const total = (Math.round((subtotal + shipping) * 100) / 100).toFixed(2);

  const orderRef = "LSGC-" + Date.now().toString(36).toUpperCase();
  const [givenName, ...rest] = String(address.name).trim().split(/\s+/);
  const webhookUrl = new URL(request.url).origin + "/webhook";

  const payment = await mollie(env, "/payments", {
    method: "POST",
    body: JSON.stringify({
      amount: { currency: "EUR", value: total },
      description: (orderRef + " – " + lines.join(", ")).slice(0, 250),
      redirectUrl: base + "merci.html?ref=" + orderRef,
      webhookUrl,
      locale: LOCALES[countryCode],
      billingAddress: {
        givenName,
        familyName: rest.join(" ") || givenName,
        email: address.email,
        streetAndNumber: address.street,
        postalCode: address.postal,
        city: address.city,
        country: countryCode
      },
      shippingAddress: {
        givenName,
        familyName: rest.join(" ") || givenName,
        streetAndNumber: address.street,
        postalCode: address.postal,
        city: address.city,
        country: countryCode
      },
      metadata: { orderRef, items: lines, shipping, customerEmail: address.email }
    })
  });

  return json(request, { checkoutUrl: payment._links.checkout.href, paymentId: payment.id, orderRef });
}

async function paymentStatus(request, env) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^tr_[A-Za-z0-9]+$/.test(id)) return json(request, { error: "Identifiant invalide" }, 400);
  const payment = await mollie(env, "/payments/" + id);
  return json(request, { status: payment.status });
}

async function webhook(request, env) {
  // Mollie envoie « id=tr_xxx » ; on relit le paiement pour connaître son statut réel.
  const form = await request.formData();
  const id = form.get("id");
  if (typeof id === "string" && /^tr_[A-Za-z0-9]+$/.test(id)) {
    const payment = await mollie(env, "/payments/" + id);
    if (payment.status === "paid") {
      // Commande payée. Les détails (articles, adresse) sont visibles dans le
      // dashboard Mollie. L'envoi d'e-mails de confirmation pourra être ajouté ici.
      console.log("Paiement reçu", id, payment.metadata && payment.metadata.orderRef);
    }
  }
  return new Response("OK", { status: 200 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
    try {
      if (url.pathname === "/create-payment" && request.method === "POST") return await createPayment(request, env);
      if (url.pathname === "/status" && request.method === "GET") return await paymentStatus(request, env);
      if (url.pathname === "/webhook" && request.method === "POST") return await webhook(request, env);
      return json(request, { error: "Introuvable" }, 404);
    } catch (e) {
      return json(request, { error: e.message || "Erreur serveur" }, 500);
    }
  }
};
