import { inspectCertificate } from "./inspectCertificate";

self.onmessage = async ({ data }: MessageEvent<{ file: File; password: string; ruc: string }>) => {
  try {
    const bytes = new Uint8Array(await data.file.arrayBuffer());
    try {
      self.postMessage(inspectCertificate(bytes, data.password, data.ruc));
    } finally {
      bytes.fill(0);
    }
  } catch {
    self.postMessage({ status: "error", message: "No se pudo leer el archivo. Vuelve a seleccionarlo." });
  }
};
