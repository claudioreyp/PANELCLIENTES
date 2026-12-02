// @vitest-environment node
import forge from "node-forge";
import { describe, expect, it } from "vitest";
import { inspectCertificate } from "./inspectCertificate";

const keys = forge.pki.rsa.generateKeyPair(1024);
const ruc = "20900000001";
const day = Date.UTC(2026, 0, 1);
const password = "sintética";

function fixture(attributes: forge.pki.CertificateField[], withKey = true) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date("2025-01-01T00:00:00Z");
  cert.validity.notAfter = new Date("2027-01-01T00:00:00Z");
  cert.setSubject(attributes);
  cert.setIssuer([{ name: "commonName", value: "Emisor de prueba" }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const archive = forge.pkcs12.toPkcs12Asn1(withKey ? keys.privateKey : null, cert, password, { count: 8 });
  return Uint8Array.from(forge.asn1.toDer(archive).getBytes(), c => c.charCodeAt(0));
}

describe("comprobación local del PKCS#12", () => {
  const bytes = fixture([{ shortName: "OU", value: `RUC: ${ruc}` }]);
  it("abre el archivo y coteja el RUC y la vigencia de la clave de firma", () => {
    expect(inspectCertificate(bytes, password, ruc, day)).toEqual({ status: "confirmed", expires: "2027-01-01" });
  });
  it("admite la identificación NTRPE del titular", () => {
    expect(inspectCertificate(fixture([{ type: "2.5.4.97", value: `NTRPE-${ruc}` }]), password, ruc, day).status).toBe("confirmed");
  });
  it("rechaza un RUC diferente o ambiguo y distingue un certificado sin RUC", () => {
    expect(inspectCertificate(bytes, password, "20900000002", day).status).toBe("error");
    expect(inspectCertificate(fixture([{ shortName: "OU", value: ruc }, { type: "2.5.4.5", value: "RUC 20900000002" }]), password, ruc, day).status).toBe("error");
    expect(inspectCertificate(fixture([{ shortName: "CN", value: ruc }]), password, ruc, day).status).toBe("unknown");
  });
  it("rechaza contraseña equivocada, archivo corrupto y ausencia de clave privada", () => {
    expect(inspectCertificate(bytes, "incorrecta", ruc, day).status).toBe("error");
    expect(inspectCertificate(new Uint8Array(5), password, ruc, day).status).toBe("error");
    expect(inspectCertificate(fixture([{ shortName: "OU", value: ruc }], false), password, ruc, day).status).toBe("error");
  });
  it("rechaza certificados vencidos o futuros", () => {
    for (const year of [2024, 2028]) {
      expect(inspectCertificate(bytes, password, ruc, Date.UTC(year, 0, 1))).toMatchObject({ status: "error", message: expect.stringContaining("vigencia") });
    }
  });
});
