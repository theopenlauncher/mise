import { currentDevice } from "@/lib/server/auth";
import { getProfile } from "@/lib/server/journal";
import { todayIn } from "@/lib/time";
import { Gate } from "@/components/Gate";
import { Journal } from "@/components/journal/Journal";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: PageProps<"/">) {
  const device = await currentDevice();
  if (!device) return <Gate />;
  const profile = await getProfile();
  const sp = await searchParams;
  const requested = typeof sp.d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.d) ? sp.d : null;
  return <Journal initialDate={requested ?? todayIn(profile.timezone)} timezone={profile.timezone} goals={profile} />;
}
