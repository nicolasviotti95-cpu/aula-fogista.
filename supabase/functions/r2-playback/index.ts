import { createClient } from "npm:@supabase/supabase-js@2";
import { S3Client, GetObjectCommand } from "npm:@aws-sdk/client-s3@3";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3";

const allowedOrigins = new Set([
  "https://nicolasviotti95-cpu.github.io",
    "https://aula.foguistauruguay.uy",
]);

function corsHeaders(origin: string | null) {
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
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");

  if (origin && !allowedOrigins.has(origin)) {
    return json({ error: "Origen no autorizado." }, 403, origin);
  }
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(origin) });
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
  const publishableKey = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const accountId = Deno.env.get("R2_ACCOUNT_ID");
  const accessKeyId = Deno.env.get("R2_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("R2_SECRET_ACCESS_KEY");
  const bucketName = Deno.env.get("R2_BUCKET_NAME");

  if (!supabaseUrl || !publishableKey) {
    return json({ error: "La función de reproducción todavía no está configurada." }, 503, origin);
  }
  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return json({ error: "Falta conectar la biblioteca privada de videos." }, 503, origin);
  }

  let body: { objectKey?: unknown; kind?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Solicitud inválida." }, 400, origin);
  }
  const objectKey = typeof body.objectKey === "string" ? body.objectKey.trim() : "";
  const kind = body.kind === "doc" ? "doc" : "video";
  if (!objectKey || objectKey.length > 1024 || objectKey.startsWith("/") || objectKey.includes("..")) {
    return json({ error: "Identificador de material inválido." }, 400, origin);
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
    .eq("kind", kind)
    .eq("storage_path", objectKey)
    .eq("active", true)
    .maybeSingle();
  if (materialError || !material) {
    return json({ error: "No tienes permiso para abrir este material." }, 403, origin);
  }

  try {
    const s3 = new S3Client({
      region: "auto",
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
    });
    const playbackUrl = await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: bucketName, Key: objectKey }),
      { expiresIn: 3600 },
    );
    return json({ playbackUrl, expiresIn: 3600 }, 200, origin);
  } catch (error) {
    console.error("No se pudo firmar la reproducción de R2.", error);
    return json({ error: "No pudimos preparar este video. Contactá al equipo del curso." }, 502, origin);
  }
});
