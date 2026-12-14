import { evaluar } from "./cupones.js";

// Lógica compartida del carrito: valida el pedido contra catalogo.json y calcula precios y envío.
// Los precios SIEMPRE salen del catálogo del servidor, nunca de lo que mande el navegador.
export const MAX_PIEZAS = 20;
const MAX_NOTA = 100;

export const limpiar = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// cupon: el cupón ya leído de KV (o null). Si el pedido trae código y el cupón no aplica, se rechaza el pedido.
// conPrecio: solo para carritos que Ana armó en el admin (leídos de KV), donde puede poner un precio especial por producto.
export function validar(pedido, catalogo, cupon = null, conPrecio = false) {
  const envio = catalogo.envio || { opciones: [] };
  const vi = validarItems(pedido && pedido.items, catalogo, conPrecio);
  if (vi.error) return vi;
  const { items, piezas } = vi;
  const nombre = limpiar(pedido.cliente && pedido.cliente.nombre, 60);
  const tel = String(pedido.cliente && pedido.cliente.tel || "").replace(/\D/g, "");
  if (nombre.length < 2) return { error: "Escribe tu nombre." };
  if (tel.length < 10 || tel.length > 13) return { error: "Escribe un teléfono de 10 dígitos." };
  const fecha = limpiar(pedido.cliente && pedido.cliente.fecha, 10);

  // Envío: el costo sale de catalogo.json, nunca del navegador.
  const op = envio.opciones.find(o => o.id === (pedido.envio && pedido.envio.id));
  if (!op) return { error: "Elige cómo quieres recibir tu pedido." };
  if (op.cotiza || typeof op.p !== "number") return { error: "Ese tipo de envío se cotiza por WhatsApp.", cotiza: true };
  let dir = null;
  if (op.dir) {
    const d = pedido.envio.dir || {};
    dir = { calle: limpiar(d.calle, 100), colonia: limpiar(d.colonia, 60), cp: String(d.cp || "").replace(/\D/g, "").slice(0, 5),
            municipio: limpiar(d.municipio, 60), estado: limpiar(d.estado, 40), refs: limpiar(d.refs, 120) };
    if (!dir.calle || !dir.colonia || !dir.municipio || !dir.estado) return { error: "Completa la dirección de envío." };
    if (dir.cp.length !== 5) return { error: "El código postal debe tener 5 dígitos." };
    // Si la opción tiene lista de CP (CDMX y área metropolitana), el CP debe estar en ella.
    if (Array.isArray(op.cps) && !op.cps.includes(dir.cp.slice(0, 2))) {
      const otra = envio.opciones.find(o => o !== op && !o.cotiza && typeof o.p === "number" && !Array.isArray(o.cps));
      return { error: `Tu código postal está fuera de CDMX y área metropolitana. Elige “${otra ? otra.n : "Envío al resto del país"}”.`, envioZona: otra ? otra.id : true };
    }
  }
  const subtotal = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);

  // Cupón: el descuento es sobre los productos (no sobre el envío).
  let descuento = 0, codigo = "";
  if (pedido.cupon) {
    const ev = evaluar(cupon, subtotal);
    if (!ev.ok) return { error: ev.motivo, cupon: true };
    descuento = ev.descuento; codigo = cupon.codigo;
  }
  const neto = subtotal - descuento;
  if (neto <= 0) return { error: "Este cupón cubre todo el pedido; escríbenos por WhatsApp para hacerlo.", cupon: true };

  // Cada opción puede tener su propio mínimo para envío gratis; si no, se usa el general.
  const minGratis = typeof op.gratisDesde === "number" ? op.gratisDesde : envio.gratisDesde;
  const gratis = typeof minGratis === "number" && neto >= minGratis;
  const costoEnvio = gratis ? 0 : op.p;
  // Con cupón, Mercado Pago recibe una sola línea con el total ya descontado (no acepta precios negativos);
  // el detalle de productos viaja aparte en "lineas" para los correos.
  const lineas = items.map(i => ({ t: i.title, q: i.quantity, p: i.unit_price, d: i.description || "" }));
  const mp = descuento
    ? [{ id: "pedido", title: `Pedido By Ana · ${piezas} pieza${piezas === 1 ? "" : "s"} · cupón ${codigo}`, quantity: 1, unit_price: neto, currency_id: "MXN" }]
    : items;
  if (costoEnvio > 0) mp.push({ id: "envio-" + op.id, title: op.n, quantity: 1, unit_price: costoEnvio, currency_id: "MXN" });
  return { items: mp, lineas, subtotal, descuento, cupon: codigo, piezas, cliente: { nombre, tel, fecha }, envio: { id: op.id, n: op.n, costo: costoEnvio, dir } };
}

// Revisa solo los productos (precio, variantes y personalización) contra el catálogo. También la usan los carritos para clienta.
export function validarItems(lista, catalogo, conPrecio = false) {
  // Productos con "oculto": true (escondidos) o "agotado": true (a la vista con "Sold Out") no se pueden comprar
  const productos = new Map([...catalogo.navidad, ...catalogo.siempre, ...(catalogo.ocultos || [])].filter(p => !p.oculto && !p.agotado).map(p => [p.id, p]));
  if (!Array.isArray(lista) || !lista.length) return { error: "El carrito está vacío." };
  if (lista.length > MAX_PIEZAS) return { error: "Demasiados productos." };
  let piezas = 0;
  const items = [];
  for (const it of lista) {
    const p = productos.get(it && it.id);
    const v = p && p.v && p.v[it.v];
    const qty = Number(it && it.qty);
    if (!v) return { error: "Hay un producto que ya no está disponible en línea." };
    if (!Number.isInteger(qty) || qty < 1) return { error: "Cantidad inválida." };
    piezas += qty;
    let tag = "";
    if (p.tag && p.tag.v.includes(it.v)) {
      tag = limpiar(it.tag, p.tag.max);
      if (!tag) return { error: `Falta el texto para "${p.t}".` };
      if (p.tag.letras) {
        tag = String(it.tag || "").toUpperCase().replace(/[^A-ZÑ]/g, "");
        if (!tag || tag.length > p.tag.max) return { error: `Escribe de 1 a ${p.tag.max} letras para "${p.t}".` };
      }
    }
    let ar = "";
    if (Array.isArray(p.ar) && p.ar.length) {
      ar = String(it.ar || "");
      if (!p.ar.includes(ar)) return { error: `Elige el aroma de "${p.t}".` };
    }
    let ini = "";
    const nIni = (Array.isArray(p.ini) && p.ini[it.v]) || 0;
    if (nIni) {
      const letras = String(it.ini || "").split(",").map(x => x.trim().toUpperCase());
      if (letras.length !== nIni || !letras.every(l => /^[A-ZÑ]$/.test(l))) return { error: `Elige ${nIni > 1 ? "las iniciales" : "la inicial"} de "${p.t}".` };
      ini = letras.join(", ");
    }
    const ops = [];
    let extra = 0;
    const lista = (p.op || []).filter(o => !o.v || o.v.includes(it.v)).flatMap(o => {
      const n = Array.isArray(o.c) ? (o.c[it.v] || 1) : (o.c || 1);
      return n > 1 ? Array.from({ length: n }, (_, k) => ({ ...o, n: `${o.n} ${k + 1}` })) : [o];
    });
    for (const o of lista) {
      const val = it.op && typeof it.op === "object" ? String(it.op[o.n] || "") : "";
      if (!o.l.includes(val)) return { error: `Falta elegir ${o.n.toLowerCase()} en "${p.t}".` };
      ops.push(`${o.n.toLowerCase()} ${val}`);
      if (o.x && typeof o.x[val] === "number") extra += o.x[val];
    }
    const nota = limpiar(it.nota, MAX_NOTA);
    const titulo = [p.t, v.n, ...ops, ini && `inicial${nIni > 1 ? "es" : ""} ${ini}`, ar && `aroma ${ar}`, tag && `“${tag}”`].filter(Boolean).join(" · ");
    const especial = conPrecio && Number.isInteger(it.p) && it.p > 0 ? it.p : 0;
    items.push({ id: p.id, title: titulo.slice(0, 250), description: nota || undefined, quantity: qty, unit_price: especial || v.p + extra, currency_id: "MXN" });
  }
  if (piezas > MAX_PIEZAS) return { error: `En línea el máximo es ${MAX_PIEZAS} piezas por pedido. Para más, escríbenos por WhatsApp.`, limite: true };
  return { items, piezas };
}
