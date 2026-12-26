import { placeholderSvg } from "@/lib/placeholder";

/**
 * DEVELOPMENT PLACEHOLDER. The seed catalog points at /images/products/<name>.jpg,
 * but there is no image storage yet. This route draws a simple labelled SVG for
 * any such path so pages render properly. In production, product images come
 * from object storage or a CDN, and nginx serves /images/ before this route is reached.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  return new Response(placeholderSvg(file), {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      // The SVG is generated, but lock it down anyway: no scripts, no external loads.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
