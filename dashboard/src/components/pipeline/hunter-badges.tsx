import { Badge } from "@/components/ui/badge";
import { SELLABILITY_THRESHOLD } from "@/lib/hunter";

/** Score de vendabilité : texte explicite en plus de la couleur (≥ 70 : vert, sinon neutre). */
export function ScoreBadge({ score }: { score: number | null }) {
  if (score === null) return null;
  const good = score >= SELLABILITY_THRESHOLD;
  return (
    <Badge
      variant="outline"
      className={good ? "border-emerald-500/50 bg-emerald-500/10 text-foreground" : "text-muted-foreground"}
      title={`Score de vendabilité ${score}/100 (seuil ${SELLABILITY_THRESHOLD})`}
    >
      Score {score}
    </Badge>
  );
}

export function SiretPill({ status }: { status: "VERIFIED" | "TO_VERIFY" }) {
  if (status !== "TO_VERIFY") return null;
  return (
    <Badge variant="outline" className="border-amber-500/50 bg-amber-500/10 text-foreground">
      SIRET à vérifier
    </Badge>
  );
}
