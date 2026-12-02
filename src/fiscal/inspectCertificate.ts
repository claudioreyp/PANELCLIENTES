import forge from "node-forge";

export type CertificateResult =
  | { status: "confirmed" | "unknown"; expires: string }
  | { status: "error"; message: string };

const identifiers: Record<string, RegExp> = {
  "2.5.4.11": /^(?:RUC[\s:-]*)?(\d{11})$/i,
  "2.5.4.97": /^NTRPE-(\d{11})$/i,
  "2.5.4.5": /^RUC[\s:-]*(\d{11})$/i,
};

export function inspectCertificate(bytes: Uint8Array<ArrayBuffer>, password: string, ruc: string, now = Date.now()): CertificateResult {
  if (!/^\d{11}$/.test(ruc) || !bytes.length || bytes.length > 1024 * 1024 || !password || password.length > 1024) {
    return { status: "error", message: "Revisa el RUC del emisor, el tamaño del archivo y la contraseña." };
  }
  try {
    const container = forge.asn1.fromDer(forge.util.createBuffer(bytes));
    const archive = forge.pkcs12.pkcs12FromAsn1(container, true, password);
    const bags = archive.safeContents.flatMap(content => content.safeBags);
    const hasMac = Array.isArray(container.value) && container.value.length === 3;
    if (!hasMac && !archive.safeContents.some(content => content.encrypted)
      && !bags.some(bag => bag.type === forge.pki.oids.pkcs8ShroudedKeyBag)) {
      return { status: "error", message: "El archivo no tiene protección que permita comprobar su contraseña." };
    }
    const keys = bags.flatMap(bag => bag.key ? [bag.key] : []);
    if (keys.length !== 1) {
      return { status: "error", message: "Se necesita un archivo con una sola clave privada de firma compatible." };
    }
    // Select the signing certificate by its actual RSA public key, independent of the order of the chain.
    const matches = bags.flatMap(({ cert }) => {
      const publicKey = cert?.publicKey;
      return cert && publicKey && "n" in publicKey && publicKey.n.equals(keys[0].n) && publicKey.e.equals(keys[0].e) ? [cert] : [];
    });
    const constraints = matches[0]?.getExtension("basicConstraints");
    if (matches.length !== 1 || (constraints && typeof constraints === "object" && "cA" in constraints && constraints.cA === true)) {
      return { status: "error", message: "No se pudo identificar un único certificado del titular que corresponda a su clave privada." };
    }
    const cert = matches[0];
    if (now < cert.validity.notBefore.getTime() || now > cert.validity.notAfter.getTime()) {
      return { status: "error", message: "El certificado está vencido o su vigencia aún no ha comenzado." };
    }
    const found = new Set<string>();
    for (const field of cert.subject.attributes) {
      const match = typeof field.value === "string" && field.type && identifiers[field.type]?.exec(field.value.trim());
      if (match) found.add(match[1]);
    }
    if (found.size && (found.size !== 1 || !found.has(ruc))) {
      return { status: "error", message: "El RUC del certificado no coincide de forma única con el del emisor." };
    }
    return { status: found.size ? "confirmed" : "unknown", expires: cert.validity.notAfter.toISOString().slice(0, 10) };
  } catch {
    return { status: "error", message: "No se pudo abrir el certificado. Revisa la contraseña y el formato del archivo." };
  }
}
