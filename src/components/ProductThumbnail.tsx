import { publicAssetUrl } from "../lib/api";
import type { Product } from "../types";

export function firstProductPhotoIds(products: Product[]): Set<number> {
  const ids = new Set<number>();
  for (const product of products) {
    if (product.image_url) ids.add(product.id);
    if (ids.size === 6) break;
  }
  return ids;
}

export function ProductThumbnail({ product, fallback, className, eager }: {
  product: Product;
  fallback: string;
  className: string;
  eager: boolean;
}) {
  const src = publicAssetUrl(product.image_url);
  return (
    <span className={`product-thumbnail ${className}`} aria-hidden="true">
      {fallback}
      {src && <img
        key={src}
        src={src}
        alt=""
        width={48}
        height={48}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        draggable={false}
        onLoad={(event) => event.currentTarget.classList.add("loaded")}
        onError={(event) => { event.currentTarget.hidden = true; }}
      />}
    </span>
  );
}
