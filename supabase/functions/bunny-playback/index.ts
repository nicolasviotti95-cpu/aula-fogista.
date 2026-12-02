import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://nicolasviotti95-cpu.github.io",
]);

function getCorsHeaders(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin)
      ? origin
      : "https://nicolasviotti95-cpu.github.io",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(origin),
      "Content-Type": "application/json",
    },
  });
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");

  if (origin && !allowedOrigins.has(origin)) {
    return json({ error: "Origen no autorizado." }, 403, origin);
  }
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: getCorsHeaders(origin) });
  }
  if (req.method !== "POST") {
    return json({ error: "Método no permitido." }, 405, origin);
  }

  const authorization = req.headers.get("authorization") || "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "");
  if (!accessToken || accessToken === authorization) {
    return json({ error: "Inicia sesión para reproducir el video." }, 401, origin);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const publishableKeysText = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  const legacyAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const bunnyLibraryId = Deno.env.get("BUNNY_LIBRARY_ID");
  const bunnyTokenKey = Deno.env.get("BUNNY_TOKEN_AUTH_KEY");

  if (!supabaseUrl || (!publishableKeysText && !legacyAnonKey)) {
    return json({ error: "La función todavía no está configurada." }, 503, origin);
  }
  if (!bunnyLibraryId || !bunnyTokenKey) {
    return json({ error: "Falta terminar la conexión de Bunny Stream." }, 503, origin);
  }

  let publishableKey = legacyAnonKey || "";
  if (publishableKeysText) {
    try {
      const keyMap = JSON.parse(publishableKeysText) as Record<string, string>;
      publishableKey = keyMap.default || Object.values(keyMap)[0] || publishableKey;
    } catch {
      return json({ error: "No se pudo leer la clave pública de Supabase." }, 503, origin);
    }
  }
  if (!publishableKey) {
    return json({ error: "Falta la clave pública de Supabase." }, 503, origin);
  }

  let body: { videoId?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Solicitud inválida." }, 400, origin);
  }
  const videoId = typeof body.videoId === "string" ? body.videoId.trim() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(videoId)) {
    return json({ error: "Identificador de video inválido." }, 400, origin);
  }

  const userClient = createClient(supabaseUrl, publishableKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userError } = await userClient.auth.getUser(accessToken);
  if (userError || !userData.user) {
    return json({ error: "La sesión no es válida. Vuelve a ingresar al aula." }, 401, origin);
  }

  const { data: accessRecord, error: accessError } = await userClient
    .from("course_access")
    .select("email")
    .maybeSingle();
  if (accessError || !accessRecord) {
    return json({ error: "Tu acceso al curso no está activo." }, 403, origin);
  }

  const { data: material, error: materialError } = await userClient
    .from("course_materials")
    .select("id")
    .eq("kind", "video")
    .eq("bunny_video_id", videoId)
    .eq("active", true)
    .maybeSingle();
  if (materialError || !material) {
    return json({ error: "No tienes permiso para abrir este video." }, 403, origin);
  }

  const expires = Math.floor(Date.now() / 1000) + 15 * 60;
  const tokenInput = new TextEncoder().encode(bunnyTokenKey + videoId + String(expires));
  const digest = await crypto.subtle.digest("SHA-256", tokenInput);
  const token = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const embedUrl = `https://iframe.mediadelivery.net/embed/${encodeURIComponent(bunnyLibraryId)}/${encodeURIComponent(videoId)}?token=${token}&expires=${expires}`;

  return json({ embedUrl, expiresAt: expires }, 200, origin);
});
