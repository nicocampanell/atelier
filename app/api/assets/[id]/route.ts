import { MAX_THUMB_BYTES, signedUrlForAsset, storeThumbnail } from "@/lib/assets";
import { requireUser } from "@/lib/auth";
import { fail, handle, ok } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bearer only → short-lived signed URL redirect. No ?token= query auth. `?size=thumb` prefers the thumbnail. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const userId = await requireUser(req);
    if (typeof userId !== "string") return userId;
    const { id } = await params;
    const url = await signedUrlForAsset(userId, id, new URL(req.url).searchParams.get("size") === "thumb");
    if (!url) return fail(404, "not_found", "File not found.");
    return Response.redirect(url, 302);
  });
}

/** Store the thumbnail of an image asset; the body is the image itself. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const userId = await requireUser(req);
    if (typeof userId !== "string") return userId;
    const tooLarge = () => fail(413, "too_large", "That thumbnail is too large.");
    // A declared length is required, so an oversized body is refused before it is read.
    const declared = Number(req.headers.get("content-length") ?? NaN);
    if (!(declared <= MAX_THUMB_BYTES)) return tooLarge();
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length > MAX_THUMB_BYTES) return tooLarge();
    const { id } = await params;
    if (!(await storeThumbnail(userId, id, bytes))) return fail(404, "not_found", "File not found.");
    return ok(null);
  });
}
