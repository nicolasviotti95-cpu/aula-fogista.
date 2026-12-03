import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  S3Client,
  UploadPartCommand,
} from "npm:@aws-sdk/client-s3@3";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3";
import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://nicolasviotti95-cpu.github.io", "https://aula.foguistauruguay.uy"]);
const PART_SIZE = 64 * 1024 * 1024;
const MAX_OBJECT_BYTES = 5 * 1024 * 1024 * 1024 * 1024;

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

function getPublishableKey() {
  const direct = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (direct) return direct;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
    return Object.values(keys).find((value) => typeof value === "string") as string | undefined;
  } catch {
    return undefined;
  }
}

function safeFileName(value: string) {
  const leaf = value.split(/[\\/]/).pop() ?? "video.mp4";
  return leaf.normalize("NFKC").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-160) || "video.mp4";
}

function moduleKey(value: string) {
  const key = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  return key || "modulo";
}

function integer(value: unknown, fallback: number) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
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

  const authorization = req.headers.get("authorization") ?? "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "");
  if (!accessToken || accessToken === authorization) {
    return json({ error: "Inicia sesión para continuar." }, 401, origin);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const publishableKey = getPublishableKey();
  if (!supabaseUrl || !publishableKey) {
    return json({ error: "No se pudo validar la sesión del aula." }, 503, origin);
  }

  const userClient = createClient(supabaseUrl, publishableKey, {
    global: { headers: { Authorization: "Bearer " + accessToken } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser(accessToken);
  if (userError || !userData.user?.email) {
    return json({ error: "Tu sesión no es válida. Vuelve a ingresar al aula." }, 401, origin);
  }

  const admins = (Deno.env.get("AULA_ADMIN_EMAILS") ?? "").split(",")
    .map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (!admins.includes(userData.user.email.toLowerCase())) {
    return json({ error: "Solo el equipo administrador puede cargar material." }, 403, origin);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Solicitud inválida." }, 400, origin);
  }

  const action = typeof body.action === "string" ? body.action : "";
  if (action === "authorize") return json({ isAdmin: true }, 200, origin);

  const accountId = Deno.env.get("R2_ACCOUNT_ID");
  const bucketName = Deno.env.get("R2_BUCKET_NAME");
  const accessKeyId = Deno.env.get("R2_WRITE_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("R2_WRITE_SECRET_ACCESS_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!accountId || !bucketName || !accessKeyId || !secretAccessKey || !serviceRoleKey) {
    return json({ error: "La carga segura todavía no está configurada en el servidor." }, 503, origin);
  }

  const s3 = new S3Client({
    region: "auto",
    endpoint: "https://" + accountId + ".r2.cloudflarestorage.com",
    credentials: { accessKeyId, secretAccessKey },
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  if (action === "list-materials") {
    const { data, error } = await adminClient.from("course_materials")
      .select("id,module_key,module_title,module_description,module_order,title,description,kind,storage_path,bunny_video_id,position,active")
      .order("module_order", { ascending: true }).order("position", { ascending: true });
    if (error) {
      console.error("No se pudo consultar course_materials.", error);
      return json({ error: "No se pudo cargar la lista de materiales." }, 502, origin);
    }
    return json({ materials: data ?? [] }, 200, origin);
  }
  if (action === "update-material") {
    const id = typeof body.id === "string" ? body.id : "";
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 180) : "";
    const moduleTitle = typeof body.moduleTitle === "string" ? body.moduleTitle.trim().slice(0, 160) : "";
    if (!/^[0-9a-f-]{36}$/i.test(id) || !title || !moduleTitle || typeof body.active !== "boolean") {
      return json({ error: "Revisa el título, el módulo y la visibilidad del material." }, 400, origin);
    }
    const { data, error } = await adminClient.from("course_materials").update({
      module_key: moduleKey(moduleTitle), module_title: moduleTitle,
      module_description: typeof body.moduleDescription === "string" ? body.moduleDescription.trim().slice(0, 500) : "",
      module_order: integer(body.moduleOrder, 0), title,
      description: typeof body.description === "string" ? body.description.trim().slice(0, 1000) : "",
      position: integer(body.position, 0), active: body.active,
    }).eq("id", id).select("id").maybeSingle();
    if (error) return json({ error: "No se pudieron guardar los cambios." }, 502, origin);
    if (!data) return json({ error: "No encontramos ese material." }, 404, origin);
    return json({ ok: true }, 200, origin);
  }

  if (action === "delete-material") {
    const id = typeof body.id === "string" ? body.id : "";
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return json({ error: "Identificador de material inválido." }, 400, origin);
    }
    const { data: material, error: lookupError } = await adminClient
      .from("course_materials")
      .select("id,storage_path,bunny_video_id")
      .eq("id", id)
      .maybeSingle();
    if (lookupError) return json({ error: "No se pudo localizar el material." }, 502, origin);
    if (!material) return json({ error: "No encontramos ese material." }, 404, origin);
    const objectKey = typeof material.storage_path === "string" ? material.storage_path : "";
    if (!(objectKey.startsWith("videos/") || objectKey.startsWith("documents/")) || objectKey.includes("..")) {
      return json({ error: "Este material no tiene un archivo de R2 que se pueda eliminar desde el aula." }, 400, origin);
    }
    try {
      await s3.send(new DeleteObjectCommand({ Bucket: bucketName, Key: objectKey }));
    } catch (error) {
      console.error("No se pudo eliminar el archivo de R2.", error);
      return json({ error: "No se pudo eliminar el archivo privado. La ficha sigue en el aula." }, 502, origin);
    }
    const { data: deleted, error: deleteError } = await adminClient.from("course_materials")
      .delete().eq("id", id).select("id").maybeSingle();
    if (deleteError || !deleted) {
      console.error("No se pudo eliminar la ficha de course_materials.", deleteError);
      return json({ error: "No se pudo completar la eliminación del material." }, 502, origin);
    }
    return json({ ok: true }, 200, origin);
  }

  if (action === "initiate") {
    const fileName = typeof body.fileName === "string" ? safeFileName(body.fileName) : "";
    const contentType = typeof body.contentType === "string" ? body.contentType.slice(0, 120) : "";
    const kind = body.kind === "doc" ? "doc" : "video";
    const fileSize = Number(body.fileSize);
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 180) : "";
    const description = typeof body.description === "string" ? body.description.trim().slice(0, 1000) : "";
    const moduleTitle = typeof body.moduleTitle === "string" ? body.moduleTitle.trim().slice(0, 160) : "";
    const moduleDescription = typeof body.moduleDescription === "string" ? body.moduleDescription.trim().slice(0, 500) : "";
    const validFile = kind === "doc"
      ? fileName.toLowerCase().endsWith(".pdf") && contentType === "application/pdf"
      : contentType.startsWith("video/");
    if (!fileName || !title || !moduleTitle || !validFile ||
      !Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_OBJECT_BYTES) {
      return json({ error: "Revisa el título, el módulo y el archivo." }, 400, origin);
    }
    const partCount = Math.ceil(fileSize / PART_SIZE);
    if (partCount > 10000) return json({ error: "El video supera el tamaño máximo admitido." }, 400, origin);

    const objectKey = (kind === "doc" ? "documents/" : "videos/") + crypto.randomUUID() + "-" + fileName;
    try {
      const started = await s3.send(new CreateMultipartUploadCommand({
        Bucket: bucketName,
        Key: objectKey,
        ContentType: contentType,
      }));
      if (!started.UploadId) throw new Error("R2 no devolvió un identificador de carga.");
      return json({
        uploadId: started.UploadId,
        objectKey,
        partSize: PART_SIZE,
        partCount,
        metadata: {
          module_key: moduleKey(moduleTitle),
          module_title: moduleTitle,
          module_description: moduleDescription,
          module_order: integer(body.moduleOrder, 0),
          title,
          description,
          position: integer(body.position, 0),
          kind,
          contentType,
        },
      }, 200, origin);
    } catch (error) {
      console.error("No se pudo iniciar la carga multipart de R2.", error);
      return json({ error: "No pudimos iniciar la carga. Inténtalo de nuevo." }, 502, origin);
    }
  }

  const objectKey = typeof body.objectKey === "string" ? body.objectKey : "";
  const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";
  if (!(objectKey.startsWith("videos/") || objectKey.startsWith("documents/")) || objectKey.includes("..") || !uploadId) {
    return json({ error: "Identificador de carga inválido." }, 400, origin);
  }

  if (action === "sign-part") {
    const partNumber = Number(body.partNumber);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      return json({ error: "Número de parte inválido." }, 400, origin);
    }
    try {
      const uploadUrl = await getSignedUrl(s3, new UploadPartCommand({
        Bucket: bucketName,
        Key: objectKey,
        UploadId: uploadId,
        PartNumber: partNumber,
      }), { expiresIn: 3600 });
      return json({ uploadUrl }, 200, origin);
    } catch (error) {
      console.error("No se pudo firmar una parte de R2.", error);
      return json({ error: "No pudimos preparar una parte del video." }, 502, origin);
    }
  }

  if (action === "abort") {
    try {
      await s3.send(new AbortMultipartUploadCommand({
        Bucket: bucketName,
        Key: objectKey,
        UploadId: uploadId,
      }));
      return json({ ok: true }, 200, origin);
    } catch (error) {
      console.error("No se pudo cancelar la carga de R2.", error);
      return json({ error: "No pudimos cancelar la carga incompleta." }, 502, origin);
    }
  }

  if (action === "complete") {
    const rawParts = Array.isArray(body.parts) ? body.parts : [];
    if (!rawParts.length || rawParts.length > 10000) {
      return json({ error: "La lista de partes está incompleta." }, 400, origin);
    }
    const parts = rawParts.map((part) => {
      const item = part as Record<string, unknown>;
      return { PartNumber: Number(item.partNumber), ETag: typeof item.etag === "string" ? item.etag : "" };
    }).sort((a, b) => a.PartNumber - b.PartNumber);
    if (parts.some((part, index) => !Number.isInteger(part.PartNumber) ||
      part.PartNumber !== index + 1 || !part.ETag)) {
      return json({ error: "El orden de las partes no es válido." }, 400, origin);
    }

    const metadata = body.metadata as Record<string, unknown> | undefined;
    const title = typeof metadata?.title === "string" ? metadata.title.trim().slice(0, 180) : "";
    const moduleTitle = typeof metadata?.module_title === "string" ? metadata.module_title.trim().slice(0, 160) : "";
    const contentType = typeof metadata?.contentType === "string" ? metadata.contentType : "";
    const validMaterial = metadata?.kind === "video"
      ? objectKey.startsWith("videos/") && contentType.startsWith("video/")
      : metadata?.kind === "doc" && objectKey.startsWith("documents/") && contentType === "application/pdf";
    if (!title || !moduleTitle || !validMaterial) {
      return json({ error: "Faltan datos del material para publicarlo en el aula." }, 400, origin);
    }

    try {
      await s3.send(new CompleteMultipartUploadCommand({
        Bucket: bucketName,
        Key: objectKey,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      }));
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: insertError } = await adminClient.from("course_materials").insert({
        module_key: moduleKey(moduleTitle),
        module_title: moduleTitle,
        module_description: typeof metadata.module_description === "string" ? metadata.module_description.slice(0, 500) : "",
        module_order: integer(metadata.module_order, 0),
        title,
        description: typeof metadata.description === "string" ? metadata.description.slice(0, 1000) : "",
        kind: metadata.kind,
        storage_path: objectKey,
        position: integer(metadata.position, 0),
        active: true,
      });
      if (insertError) {
        console.error("Material subido, pero no se pudo registrar en el catálogo.", insertError);
        return json({ error: "El material quedó almacenado, pero falta registrarlo en el aula. Contacta al equipo." }, 502, origin);
      }
      return json({ ok: true, title, objectKey }, 200, origin);
    } catch (error) {
      console.error("No se pudo finalizar la carga multipart de R2.", error);
      return json({ error: "No pudimos finalizar la carga del video." }, 502, origin);
    }
  }

  return json({ error: "Acción no reconocida." }, 400, origin);
});
