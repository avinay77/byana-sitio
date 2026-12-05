// /api/admin/carritos — Ana arma un carrito para una clienta y le manda el enlace byana.mx/?carrito=<ID>.
// GET lista, POST crea (valida productos y cupón contra el catálogo), DELETE ?id= borra. Protegido con ADMIN_KEY.
import { json, revisar } from "../../../lib/admin.js";
import { validarItems, limpiar } from "../../../lib/pedido.js";
import { leerCupon, evaluar, publico } from "../../../lib/cupones.js";
import { aleatorio } from "../../../lib/cuenta.js";
import { DIAS_CARRITO, normalizarId, idValido, limpiarItem } from "../../../lib/carritos.js";

const catalogo = async ({ env, request }) => (await env.ASSETS.fetch(new URL("/catalogo.json", request.url))).json();

export async function onRequestGet(ctx) {
  const no = revisar(ctx); if (no) return no;
  const out = [];
  let cursor;
  do {
    const r = await ctx.env.BYANA.list({ prefix: "carrito:", cursor });
    for (const k of r.keys) out.push({ id: k.name.slice(8), ...(k.metadata || {}), vence: k.expiration ? new Date(k.expiration * 1000).toISOString() : "" });
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  out.sort((a, b) => String(b.creado || "").localeCompare(String(a.creado || "")));
  return json(200, { carritos: out, dias: DIAS_CARRITO });
}

// Cuerpo: { items: [...como el carrito del sitio], cupon?, nota? (la ve la clienta), para? (solo para Ana) }
export async function onRequestPost(ctx) {
  const no = revisar(ctx); if (no) return no;
  const { env } = ctx;
  let b; try { b = await ctx.request.json(); } catch { return json(400, { error: "Datos inválidos." }); }
  const items = Array.isArray(b.items) ? b.items.slice(0, 25).map(limpiarItem) : [];
  const r = validarItems(items, await catalogo(ctx), true);
  if (r.error) return json(400, { error: r.error });
  if (r.piezas > 20) return json(400, { error: "En línea el máximo es 20 piezas por pedido." });
  const subtotal = r.items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
  let cupon = null;
  if (b.cupon) {
    const c = await leerCupon(env, b.cupon);
    if (!c) return json(400, { error: "Ese cupón no existe o está desactivado." });
    const ev = evaluar(c, subtotal);
    if (!ev.ok) return json(400, { error: `El cupón ${c.codigo} no aplica a este carrito: ${ev.motivo}` });
    cupon = publico(c);
  }
  let id = "";
  for (let i = 0; i < 6 && !id; i++) { const x = aleatorio(6); if (!(await env.BYANA.get("carrito:" + x))) id = x; }
  if (!id) return json(500, { error: "No se pudo crear el enlace. Intenta de nuevo." });
  const creado = new Date().toISOString();
  const carrito = { id, items, cupon, nota: limpiar(b.nota, 300), para: limpiar(b.para, 60), creado };
  const resumen = r.items.map(i => `${i.quantity} × ${i.title}`).join(", ").slice(0, 400);
  await env.BYANA.put("carrito:" + id, JSON.stringify(carrito), {
    expirationTtl: DIAS_CARRITO * 86400,
    metadata: { para: carrito.para, piezas: r.piezas, subtotal, cupon: cupon ? cupon.codigo : "", resumen, creado },
  });
  return json(200, { id, url: `https://byana.mx/?carrito=${id}`, subtotal, piezas: r.piezas });
}

export async function onRequestDelete(ctx) {
  const no = revisar(ctx); if (no) return no;
  const id = normalizarId(new URL(ctx.request.url).searchParams.get("id"));
  if (!idValido(id)) return json(400, { error: "Falta el enlace." });
  await ctx.env.BYANA.delete("carrito:" + id);
  return json(200, { ok: true });
}
