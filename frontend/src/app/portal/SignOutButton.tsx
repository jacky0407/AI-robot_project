"use client";

import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import { A } from "../theme";

export default function SignOutButton() {
  const router = useRouter();

  const handleSignOut = async () => {
    await createClient().auth.signOut();
    router.push("/");
    router.refresh();
  };

  return (
    <button
      onClick={handleSignOut}
      style={{ height: "34px", padding: "0 12px", fontSize: "13px", borderRadius: "8px", border: `1px solid ${A.line}`, backgroundColor: A.card, color: A.ink, cursor: "pointer" }}
    >
      登出
    </button>
  );
}
