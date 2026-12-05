// /api/carrito?id=XXXXXX → el carrito que Ana armó para una clienta (productos, cupón y mensaje).
// Los precios no vienen de aquí: el sitio los toma del catálogo y crear-pago los vuelve a calcular al cobrar.
import { leerCarrito, normalizarId } from "../../lib/carritos.js";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function onRequestGet({ request, env }) {
  if (!env.BYANA) return json(503, { error: "No disponible." });
  const id = normalizarId(new URL(request.url).searchParams.get("id"));
  try {
    const { value: c } = await leerCarrito(env, id);
    if (!c) return json(404, { error: "Este enlace ya venció o no existe. Escríbenos y te mandamos uno nuevo." });
    if (c.pagado) return json(410, { error: "Este pedido ya está pagado. ¡Gracias!", pagado: true });
    return json(200, { id: c.id, items: c.items, cupon: c.cupon, nota: c.nota });
  } catch (e) {
    console.error("KV no respondió (carrito)", e);
    return json(503, { error: "No pudimos abrir tu carrito en este momento. Intenta en unos minutos." });
  }
}
