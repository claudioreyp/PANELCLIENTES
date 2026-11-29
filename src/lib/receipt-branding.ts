import type { PrintSettings, ReceiptBranding } from "../types/settings";

export const defaultReceiptBranding: ReceiptBranding = {
  logo_source: "branch", custom_logo: null, footer: "", boleta_footer: "", factura_footer: "",
  boleta_subtitle: "", factura_subtitle: "",
};

export function readReceiptBranding(value: Record<string, unknown>): ReceiptBranding {
  const copy = { ...defaultReceiptBranding };
  if (value.logo_source === "custom" || value.logo_source === "none") copy.logo_source = value.logo_source;
  copy.custom_logo = printLogo(value.custom_logo);
  for (const key of ["footer", "boleta_footer", "factura_footer", "boleta_subtitle", "factura_subtitle"] as const) {
    if (typeof value[key] === "string") copy[key] = value[key];
  }
  return copy;
}

export function printLogo(value: unknown): string | null {
  return typeof value === "string" && value.length <= 18_000 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value) ? value : null;
}

export function resolvePrintLogo(settings: Partial<PrintSettings>) {
  const brand = settings.receipt_branding ?? defaultReceiptBranding;
  if (brand.logo_source === "none") return null;
  return printLogo(brand.logo_source === "custom" ? brand.custom_logo : settings.branch_print_logo);
}

export function receiptFooter(settings: Partial<PrintSettings>, kind: "nota" | "boleta" | "factura") {
  const brand = settings.receipt_branding ?? defaultReceiptBranding;
  const specific = kind === "nota"
    ? (settings.customer_ticket_footer_enabled ? settings.customer_ticket_footer_text : "")
    : brand[`${kind}_footer`];
  return specific?.trim() || brand.footer.trim();
}

export async function preparePrintLogo(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || !file.size || file.size > 200 * 1024) {
    throw new Error("Elige un PNG, JPG o WebP de hasta 200 KB.");
  }
  const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const png = signature.slice(0, 8).join(",") === "137,80,78,71,13,10,26,10";
  const jpeg = signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff;
  const webp = String.fromCharCode(...signature.slice(0, 4), ...signature.slice(8, 12)) === "RIFFWEBP";
  if (!png && !jpeg && !webp) throw new Error("El archivo debe contener una imagen PNG, JPG o WebP.");
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalHeight || img.naturalWidth * img.naturalHeight > 16_000_000) throw new Error("Reduce las dimensiones de la imagen.");
    // Normalize to ink and paper before storing the small, self-contained bitmap.
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("El navegador no pudo preparar el logo.");
    for (const width of [320, 256, 192, 144]) {
      const scale = Math.min(1, width / img.naturalWidth, (width / 2) / img.naturalHeight);
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        const value = 0.2126 * pixels.data[i] + 0.7152 * pixels.data[i + 1] + 0.0722 * pixels.data[i + 2] >= 160 ? 255 : 0;
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value;
      }
      ctx.putImageData(pixels, 0, 0);
      const result = printLogo(canvas.toDataURL("image/png"));
      if (result) return result;
    }
    throw new Error("Usa un logo más sencillo para la impresión térmica.");
  } finally {
    URL.revokeObjectURL(url);
  }
}
