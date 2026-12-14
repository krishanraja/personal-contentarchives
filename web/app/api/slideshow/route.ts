import { slideshow } from "@/lib/display";

export const dynamic = "force-dynamic";
export function GET(req: Request) {
  return slideshow(req);
}
