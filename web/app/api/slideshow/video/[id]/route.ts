import { slideshow } from "@/lib/display";

export const dynamic = "force-dynamic";
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return slideshow(req, (await ctx.params).id, true);
}
