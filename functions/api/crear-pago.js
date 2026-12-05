// Cloudflare Pages Function: /api/crear-pago
// GET  → { activo } para que el sitio sepa si muestra el botón de Mercado Pago.
// POST → valida el carrito con catalogo.json y crea la preferencia de Checkout Pro por el TOTAL (productos + envío).
// Variables (Cloudflare → proyecto → Settings → Variables and Secrets): MP_ACCESS_TOKEN (secreto).
import { validar } from "../../lib/pedido.js";
import { leerCupon } from "../../lib/cupones.js";
import { leerCarrito, idValido } from "../../lib/carritos.js";
import { sesion, leerCliente, guardarCliente, leerReferido, soloTel, cuponAmigo, MINIMO_REFERIDO } from "../../lib/cuenta.js";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const catalogo = async ({ env, request }) => (await env.ASSETS.fetch(new URL("/catalogo.json", request.url))).json();

export const onRequestGet = ({ env }) => json(200, { activo: !!env.MP_ACCESS_TOKEN });

export async function onRequestPost(context) {
  const { request, env } = context;
  const token = env.MP_ACCESS_TOKEN;
  if (!token) return json(503, { error: "El pago en línea todavía no está activo.", sinConfigurar: true });

  let pedido;
  try { pedido = await request.json(); } catch { return json(400, { error: "Pedido inválido." }); }
  // Cuenta (opcional) y "recomienda a un amigo": el código de amigo da $100 desde $500, solo en la primera compra.
  // Si KV falla (por ejemplo, se acabó el límite diario), se cobra igual sin cuenta; solo cupones y códigos de amigo se detienen.
  let cuenta = "";
  try { cuenta = env.BYANA && pedido ? await sesion(env, request) : ""; } catch (e) { console.error("KV no respondió (sesión)", e); }
  // Carrito armado por Ana (byana.mx/?carrito=ID): los productos, precios especiales y cupón salen de KV, no del navegador.
  let armado = null;
  if (pedido && idValido(pedido.carrito) && env.BYANA) {
    try { armado = (await leerCarrito(env, pedido.carrito)).value; }
    catch (e) { console.error("KV no respondió (carrito)", e); return json(503, { error: "No pudimos abrir tu carrito en este momento. Intenta en unos minutos." }); }
    if (!armado) return json(400, { error: "Este enlace ya venció. Escríbenos y te mandamos uno nuevo.", carrito: true });
    if (armado.pagado) return json(400, { error: "Este pedido ya está pagado. ¡Gracias!", carrito: true });
    pedido.items = armado.items; delete pedido.referido;
    if (armado.cupon) pedido.cupon = armado.cupon.codigo;
  }
  let referido = "", cupon = null;
  try {
  if (pedido && pedido.referido && env.BYANA) {
    const rf = await leerReferido(env, pedido.referido);
    if (!rf) return json(400, { error: "Ese código de amigo ya no existe.", cupon: true });
    const tel = soloTel(pedido.cliente && pedido.cliente.tel);
    if (rf.email === cuenta || (rf.tel && rf.tel === tel))
      return json(400, { error: "No puedes usar tu propio código de recomendación.", cupon: true });
    const ya = (tel.length === 10 && await env.BYANA.get("compro:tel:" + tel)) || (cuenta && await env.BYANA.get("compro:" + cuenta));
    if (ya) return json(400, { error: "El descuento de amigo es solo para la primera compra.", cupon: true });
    referido = rf.codigo; cupon = cuponAmigo(rf); pedido.cupon = rf.codigo;
  } else if (pedido && pedido.cupon) cupon = await leerCupon(env, pedido.cupon);
  } catch (e) {
    console.error("KV no respondió (cupón)", e);
    return json(503, { error: "En este momento no podemos revisar cupones. Quita el cupón para pagar, o pide por WhatsApp y te respetamos el descuento.", cupon: true });
  }
  const r = validar(pedido, await catalogo(context), cupon, !!armado);
  if (r.error) return json(400, r.cupon && referido ? { ...r, error: `El descuento de amigo aplica en compras desde $${MINIMO_REFERIDO} en productos.` } : r);
  if (cuenta) {
    // Guarda nombre, WhatsApp y dirección para la próxima compra.
    try {
      const c = await leerCliente(env, cuenta);
      if (c) { c.nombre = r.cliente.nombre; c.tel = soloTel(r.cliente.tel); if (r.envio.dir) c.dir = r.envio.dir; await guardarCliente(env, c); }
    } catch (e) { console.error("No se pudo guardar la cuenta", e); }
  }

  const base = new URL(request.url).origin;
  const ref = "BA-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
  const preferencia = {
    items: r.items,
    payer: Object.assign({ name: r.cliente.nombre, phone: { number: r.cliente.tel } },
      r.envio.dir ? { address: { zip_code: r.envio.dir.cp, street_name: r.envio.dir.calle } } : {}),
    external_reference: ref,
    statement_descriptor: "BYANA",
    back_urls: { success: `${base}/?pago=ok`, pending: `${base}/?pago=pendiente`, failure: `${base}/?pago=error` },
    auto_return: "approved",
    // Mercado Pago avisa aquí cada pago; mp-webhook lo verifica y le manda el correo a Ana.
    notification_url: `${base}/api/mp-webhook`,
    metadata: { cliente: r.cliente.nombre, telefono: r.cliente.tel, piezas: r.piezas,
      envio: r.envio.n, direccion: r.envio.dir ? Object.values(r.envio.dir).filter(Boolean).join(", ") : "",
      ...(cuenta ? { cuenta } : {}), ...(referido ? { referido } : {}), ...(armado ? { carrito: armado.id, ...(armado.para ? { para: armado.para } : {}), ...(armado.nota ? { mensaje: armado.nota.slice(0, 300) } : {}) } : {}),
      ...(r.descuento ? { cupon: r.cupon, descuento: r.descuento, lineas: JSON.stringify(r.lineas).slice(0, 6000) } : {}),
      subtotal: r.subtotal },
  };

  try {
    const res = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Idempotency-Key": ref },
      body: JSON.stringify(preferencia),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.init_point) {
      console.error("Mercado Pago respondió", res.status, JSON.stringify(data).slice(0, 500));
      const motivo = [res.status, data.error, data.message].filter(Boolean).join(" · ").slice(0, 160);
      return json(502, { error: "No pudimos conectar con Mercado Pago. Intenta de nuevo o pide por WhatsApp.", motivo });
    }
    const total = r.items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
    return json(200, { url: data.init_point, ref, total });
  } catch (e) {
    console.error(e);
    return json(502, { error: "No pudimos conectar con Mercado Pago. Intenta de nuevo o pide por WhatsApp." });
  }
}
