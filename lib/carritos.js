// Carritos que Ana arma para una clienta: se guardan en KV como carrito:<ID> y la clienta los abre con byana.mx/?carrito=<ID>.
import { limpiar } from "./pedido.js";

export const DIAS_CARRITO = 30;
export const idValido = id => /^[A-Z0-9]{6}$/.test(String(id || ""));
export const normalizarId = id => String(id || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
export const leerCarrito = (env, id) => idValido(id) ? env.BYANA.getWithMetadata("carrito:" + id, "json") : { value: null };

// Solo se guardan los campos que usa el carrito del sitio (nada de precios: esos siempre salen del catálogo al cobrar).
export const limpiarItem = i => {
  const o = { id: limpiar(i.id, 20), v: Math.max(0, Math.floor(Number(i.v) || 0)), qty: Math.max(1, Math.floor(Number(i.qty) || 1)) };
  for (const k of ["tag", "ar", "ini"]) if (i[k]) o[k] = limpiar(i[k], 40);
  if (i.nota) o.nota = limpiar(i.nota, 100);
  const precio = Math.round(Number(i.p));
  if (precio > 0 && precio <= 100000) o.p = precio; // precio especial por pieza, solo lo pone Ana
  if (i.op && typeof i.op === "object") {
    o.op = {};
    for (const [k, v] of Object.entries(i.op).slice(0, 12)) o.op[limpiar(k, 40)] = limpiar(v, 60);
  }
  return o;
};

// Marca el carrito como pagado (lo llama el webhook de Mercado Pago). Se queda guardado 30 días más para el historial.
export async function marcarPagado(env, id, ref) {
  if (!idValido(id)) return;
  const { value, metadata } = await env.BYANA.getWithMetadata("carrito:" + id, "json");
  if (!value || value.pagado) return;
  value.pagado = ref; value.pagadoEn = new Date().toISOString();
  await env.BYANA.put("carrito:" + id, JSON.stringify(value), { expirationTtl: DIAS_CARRITO * 86400, metadata: { ...(metadata || {}), pagado: ref } });
}
