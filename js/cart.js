/* ============================================
   PANIER – Le Sans Gluten de Christine
   - Stockage localStorage
   - Livraison Mondial Relay (Belgique + France), dégressive :
       < 10 € : 4,90 € | 10 à < 20 € : 3,90 € | 20 à < 30 € : 2,90 € | dès 30 € : gratuite
   - Retrait chez Christine : gratuit
   - 1 paquet mystère offert par tranche de 10 paquets achetés
   ============================================ */

// Paliers de livraison (montant des produits à partir duquel le tarif s'applique)
const SHIPPING_TIERS = [
  { min: 0, cost: 4.9 },
  { min: 10, cost: 3.9 },
  { min: 20, cost: 2.9 },
  { min: 30, cost: 0 }
];
const GIFT_EVERY = 10; // 1 paquet mystère offert par tranche de 10 paquets

// URL du Worker Cloudflare (paiement Mollie)
const CHECKOUT_API = "https://christine-mollie.formaphil.workers.dev";

const CART_KEY = "lsgc_cart";
const ADDRESS_KEY = "lsgc_address";
const DELIVERY_KEY = "lsgc_delivery";

function getCart() {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY)) || [];
  } catch (e) {
    return [];
  }
}

function saveCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  updateCartBadge();
}

// Les identifiants produits sont des textes (ids Firestore) : toujours comparés en String
function addToCart(product) {
  const cart = getCart();
  const existing = cart.find(item => String(item.id) === String(product.id));
  if (existing) {
    existing.qty += 1;
  } else {
    cart.push({ id: String(product.id), name: product.name, price: product.price, image: product.image, qty: 1 });
  }
  saveCart(cart);
  renderCart();
  openCart();
}

function removeFromCart(id) {
  let cart = getCart().filter(item => String(item.id) !== String(id));
  saveCart(cart);
  renderCart();
}

// Aligne le panier sur le catalogue actuel (prix, nom, photo) et retire les produits
// supprimés, masqués ou en rupture, pour éviter un refus au moment du paiement.
function syncCartWithCatalog(products) {
  const cart = getCart();
  if (cart.length === 0) return;
  const synced = [];
  cart.forEach(item => {
    const p = products.find(x => String(x.id) === String(item.id));
    if (p && p.stock) synced.push({ id: String(p.id), name: p.name, price: p.price, image: p.image, qty: item.qty });
  });
  saveCart(synced);
  renderCart();
}

function changeQty(id, delta) {
  const cart = getCart();
  const item = cart.find(i => String(i.id) === String(id));
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) {
    removeFromCart(id);
    return;
  }
  saveCart(cart);
  renderCart();
}

function cartSubtotal(cart) {
  return cart.reduce((sum, item) => sum + item.price * item.qty, 0);
}

function cartCount(cart) {
  return cart.reduce((sum, item) => sum + item.qty, 0);
}

function giftCount(cart) {
  return Math.floor(cartCount(cart) / GIFT_EVERY);
}

function getDeliveryMode() {
  try {
    return localStorage.getItem(DELIVERY_KEY) === "pickup" ? "pickup" : "ship";
  } catch (e) {
    return "ship";
  }
}

function setDeliveryMode(mode) {
  try { localStorage.setItem(DELIVERY_KEY, mode === "pickup" ? "pickup" : "ship"); } catch (e) {}
  renderCart();
}

// Tarif de livraison selon le montant des produits et le mode (livraison / retrait)
function shippingCost(subtotal, mode) {
  if (mode === "pickup") return 0;
  const s = Math.round(subtotal * 100) / 100;
  let cost = SHIPPING_TIERS[0].cost;
  SHIPPING_TIERS.forEach(t => { if (s >= t.min) cost = t.cost; });
  return cost;
}

// Prochain palier de livraison moins cher (null si déjà gratuit)
function nextShippingTier(subtotal) {
  const s = Math.round(subtotal * 100) / 100;
  return SHIPPING_TIERS.find(t => t.min > s) || null;
}

function updateCartBadge() {
  const badge = document.getElementById("cart-badge");
  if (!badge) return;
  const count = cartCount(getCart());
  badge.textContent = count;
  badge.style.display = count > 0 ? "flex" : "none";
}

function fmt(n) {
  return n.toFixed(2).replace(".", ",") + " €";
}

function applyDeliveryUI(mode) {
  const shipFields = document.getElementById("ship-fields");
  const pickupNote = document.getElementById("pickup-note");
  if (shipFields) shipFields.style.display = mode === "pickup" ? "none" : "block";
  if (pickupNote) pickupNote.style.display = mode === "pickup" ? "block" : "none";
  document.querySelectorAll('input[name="delivery"]').forEach(r => { r.checked = (r.value === mode); });
  const title = document.getElementById("address-title");
  if (title) title.textContent = mode === "pickup" ? "🏪 Vos coordonnées" : "📦 Adresse de livraison";
}

function renderCart() {
  const list = document.getElementById("cart-items");
  const emptyMsg = document.getElementById("cart-empty");
  const summary = document.getElementById("cart-summary");
  const addressForm = document.getElementById("address-form");
  if (!list) return;

  const cart = getCart();
  const mode = getDeliveryMode();
  list.innerHTML = "";

  const shipNotice = document.getElementById("cart-shipping-notice");
  const giftNotice = document.getElementById("cart-gift-notice");

  if (cart.length === 0) {
    if (emptyMsg) emptyMsg.style.display = "block";
    if (summary) summary.style.display = "none";
    if (addressForm) addressForm.style.display = "none";
    if (shipNotice) shipNotice.style.display = "none";
    if (giftNotice) giftNotice.style.display = "none";
    return;
  }
  if (emptyMsg) emptyMsg.style.display = "none";
  if (summary) summary.style.display = "block";
  if (addressForm) {
    addressForm.style.display = "block";
    loadAddressForm();
  }
  applyDeliveryUI(mode);

  cart.forEach(item => {
    const row = document.createElement("div");
    row.className = "cart-row";
    // Texte et ids injectés sans innerHTML ni onclick (évite les bugs d'apostrophes)
    row.innerHTML = `
      <img class="cart-row-img" alt="">
      <div class="cart-row-info">
        <div class="cart-row-name"></div>
        <div class="cart-row-price"></div>
        <div class="cart-row-qty">
          <button type="button" data-act="minus" aria-label="Diminuer">−</button>
          <span></span>
          <button type="button" data-act="plus" aria-label="Augmenter">+</button>
        </div>
      </div>
      <button type="button" class="cart-row-remove" data-act="remove" aria-label="Supprimer">✕</button>
    `;
    const img = row.querySelector(".cart-row-img");
    img.src = item.image;
    img.alt = item.name;
    img.onerror = function () { this.onerror = null; this.src = "images/placeholder-product.svg"; };
    row.querySelector(".cart-row-name").textContent = item.name;
    row.querySelector(".cart-row-price").textContent = item.price.toFixed(2) + " €";
    row.querySelector(".cart-row-qty span").textContent = item.qty;
    row.querySelector('[data-act="minus"]').addEventListener("click", () => changeQty(item.id, -1));
    row.querySelector('[data-act="plus"]').addEventListener("click", () => changeQty(item.id, 1));
    row.querySelector('[data-act="remove"]').addEventListener("click", () => removeFromCart(item.id));
    list.appendChild(row);
  });

  // Paquet(s) mystère offert(s)
  const gifts = giftCount(cart);
  if (gifts > 0) {
    const row = document.createElement("div");
    row.className = "cart-row gift-row";
    row.innerHTML = `
      <div class="cart-row-img gift-img">🎁</div>
      <div class="cart-row-info">
        <div class="cart-row-name">Paquet mystère offert${gifts > 1 ? " × " + gifts : ""}</div>
        <div class="cart-row-price">0,00 €</div>
      </div>
    `;
    list.appendChild(row);
  }

  const subtotal = cartSubtotal(cart);
  const shipping = shippingCost(subtotal, mode);
  const total = subtotal + shipping;

  document.getElementById("cart-subtotal").textContent = subtotal.toFixed(2) + " €";
  document.getElementById("cart-shipping").textContent =
    mode === "pickup" ? "Retrait gratuit" : (shipping === 0 ? "Gratuite" : shipping.toFixed(2) + " €");
  document.getElementById("cart-total").textContent = total.toFixed(2) + " €";

  // Message livraison
  if (shipNotice) {
    if (mode === "pickup") {
      shipNotice.textContent = "🏪 Retrait gratuit : nous vous contacterons pour les horaires de retrait.";
    } else {
      const next = nextShippingTier(subtotal);
      if (!next) {
        shipNotice.textContent = "🎉 Livraison gratuite débloquée !";
      } else {
        const remaining = (Math.round((next.min - subtotal) * 100) / 100).toFixed(2);
        shipNotice.textContent = next.cost === 0
          ? `Plus que ${remaining} € d'achat pour la livraison gratuite !`
          : `Plus que ${remaining} € d'achat pour une livraison à ${next.cost.toFixed(2)} €`;
      }
    }
    shipNotice.style.display = "block";
  }

  // Message paquet mystère
  if (giftNotice) {
    const left = GIFT_EVERY - (cartCount(cart) % GIFT_EVERY);
    giftNotice.textContent = gifts > 0 && left === GIFT_EVERY
      ? "🎁 Paquet mystère offert !"
      : `🎁 Plus que ${left} paquet${left > 1 ? "s" : ""} pour recevoir un paquet mystère offert`;
    giftNotice.style.display = "block";
  }
}

function openCart() {
  const drawer = document.getElementById("cart-drawer");
  const overlay = document.getElementById("cart-overlay");
  if (drawer) drawer.classList.add("open");
  if (overlay) overlay.classList.add("open");
}

function closeCart() {
  const drawer = document.getElementById("cart-drawer");
  const overlay = document.getElementById("cart-overlay");
  if (drawer) drawer.classList.remove("open");
  if (overlay) overlay.classList.remove("open");
}

function getAddress() {
  try {
    return JSON.parse(localStorage.getItem(ADDRESS_KEY)) || {};
  } catch (e) {
    return {};
  }
}

function saveAddressToStorage(address) {
  localStorage.setItem(ADDRESS_KEY, JSON.stringify(address));
}

function loadAddressForm() {
  const addr = getAddress();
  const nameEl = document.getElementById("addr-name");
  if (!nameEl) return;
  nameEl.value = addr.name || "";
  document.getElementById("addr-email").value = addr.email || "";
  document.getElementById("addr-street").value = addr.street || "";
  document.getElementById("addr-postal").value = addr.postal || "";
  document.getElementById("addr-city").value = addr.city || "";
  document.getElementById("addr-country").value = addr.country || "Belgique";
}

function readAddressForm() {
  return {
    name: document.getElementById("addr-name").value.trim(),
    email: document.getElementById("addr-email").value.trim(),
    street: document.getElementById("addr-street").value.trim(),
    postal: document.getElementById("addr-postal").value.trim(),
    city: document.getElementById("addr-city").value.trim(),
    country: document.getElementById("addr-country").value,
  };
}

// Retrait : nom + email suffisent. Livraison : adresse complète.
function isAddressComplete(addr, mode) {
  if (!addr.name || !addr.email) return false;
  if (mode === "pickup") return true;
  return !!(addr.street && addr.postal && addr.city && addr.country);
}

async function goToCheckout() {
  const cart = getCart();
  if (cart.length === 0) return;

  const mode = getDeliveryMode();
  const address = readAddressForm();
  const errorBox = document.getElementById("address-error");
  const btn = document.querySelector(".btn-checkout");

  if (!isAddressComplete(address, mode)) {
    if (errorBox) { errorBox.textContent = "Merci de remplir tous les champs."; errorBox.style.display = "block"; }
    document.getElementById("address-form").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  if (errorBox) errorBox.style.display = "none";
  saveAddressToStorage(address);

  const originalLabel = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "Redirection vers le paiement…"; }

  try {
    // Seuls les id, quantités et le mode sont envoyés : les prix sont recalculés côté serveur.
    const returnUrl = new URL("merci.html", window.location.href).href;
    const res = await fetch(CHECKOUT_API + "/create-payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: cart.map(i => ({ id: String(i.id), qty: i.qty })),
        delivery: mode,
        address,
        returnUrl
      })
    });
    const data = await res.json();
    if (!res.ok || !data.checkoutUrl) throw new Error(data.error || "Erreur de paiement");
    try {
      localStorage.setItem("lsgc_payment", JSON.stringify({
        id: data.paymentId, apiUrl: CHECKOUT_API, delivery: mode, gifts: giftCount(cart)
      }));
    } catch (e) {}
    window.location.href = data.checkoutUrl;
  } catch (e) {
    if (errorBox) { errorBox.textContent = "Le paiement n'a pas pu démarrer : " + e.message; errorBox.style.display = "block"; }
    if (btn) { btn.disabled = false; btn.textContent = originalLabel; }
  }
}

document.addEventListener("DOMContentLoaded", () => {
  updateCartBadge();
  renderCart();
});
