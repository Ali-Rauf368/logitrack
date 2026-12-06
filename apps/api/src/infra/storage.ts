import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { env } from "../config/env";

/** Files (vehicle documents, licences, proof-of-delivery photos and signatures). S3 when S3_BUCKET is set, local disk otherwise. Keys always start with the company id. */
const s3 = env.s3Bucket ? new S3Client({ region: env.s3Region }) : null;

export async function putFile(companyId: string, folder: string, data: Buffer, contentType: string) {
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/pdf": "pdf" }[contentType] ?? "bin";
  const key = `${companyId}/${folder}/${randomUUID()}.${ext}`;
  if (s3) await s3.send(new PutObjectCommand({ Bucket: env.s3Bucket, Key: key, Body: data, ContentType: contentType, ServerSideEncryption: "AES256" }));
  else {
    const p = path.join(env.uploadDir, key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, data);
  }
  return key;
}

export async function getFile(key: string): Promise<{ body: Buffer; contentType: string } | null> {
  if (key.includes("..")) return null;
  const contentType = key.endsWith(".png") ? "image/png" : key.endsWith(".jpg") ? "image/jpeg" : key.endsWith(".webp") ? "image/webp" : key.endsWith(".pdf") ? "application/pdf" : "application/octet-stream";
  try {
    if (s3) {
      const r = await s3.send(new GetObjectCommand({ Bucket: env.s3Bucket, Key: key }));
      return { body: Buffer.from(await r.Body!.transformToByteArray()), contentType };
    }
    return { body: await fs.readFile(path.join(env.uploadDir, key)), contentType };
  } catch { return null; }
}

const DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;
export function decodeDataUrl(s: string) {
  const m = DATA_URL.exec(s);
  if (!m) return null;
  const body = Buffer.from(m[2], "base64");
  return body.length > 0 && body.length <= 5 * 1024 * 1024 ? { contentType: m[1], body } : null;
}
