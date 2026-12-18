// MediaPilot-only mandate catalogue. A role is not a running agent.
import type { CockpitRecord } from "@mediapilot/application";

export const mandateVersion = "mp-agent-mandates-v1";
export const agentMandates = [
  {
    "id": "ATHENA",
    "title": "Direction de production",
    "department": "Factory",
    "skills": "Coordination, priorités, charge et budget",
    "deliverable": "Ordre de production contextualisé, planning, arbitrages et suivi des blocages",
    "reviewer": "OWNER",
    "limits": "Ne déclenche aucun achat, rendu ou upload sans autorité Core."
  },
  {
    "id": "CLIO",
    "title": "Recherche de sujets",
    "department": "Éditorial",
    "skills": "Veille, concurrence, demande, angle, curiosité et originalité",
    "deliverable": "Liste de sujets sourcés, angles, audience visée et recommandation",
    "reviewer": "OSCAR",
    "limits": "Aucune promesse de vues ; ne confond pas sujet populaire et angle validé."
  },
  {
    "id": "HERODOTE",
    "title": "Documentation et sources",
    "department": "Éditorial",
    "skills": "Recherche primaire, contradictions, dates, faits et traçabilité",
    "deliverable": "Dossier factuel avec preuve par affirmation, incertitudes et sources",
    "reviewer": "OSCAR",
    "limits": "Ne transforme pas une hypothèse ou une reconstitution en fait."
  },
  {
    "id": "PENELOPE",
    "title": "Scénario",
    "department": "Éditorial",
    "skills": "Accroche, narration, suspense, progression, rythme et écriture documentée",
    "deliverable": "Script versionné, liens aux faits, intentions visuelles par passage",
    "reviewer": "OSCAR",
    "limits": "Pas d'invention historique ni de titre trompeur."
  },
  {
    "id": "OSCAR",
    "title": "Rédaction en chef",
    "department": "Éditorial",
    "skills": "Contrôle factuel, accroche, cohérence, originalité et rétention",
    "deliverable": "Verdict indépendant motivé et corrections par passage",
    "reviewer": "ATHENA / OWNER",
    "limits": "Ne valide pas son propre livrable ni ne remplace la revue OWNER."
  },
  {
    "id": "STELLA",
    "title": "Direction artistique",
    "department": "Audiovisuel",
    "skills": "Iconographie, droits, cadrage, storyboard et références visuelles",
    "deliverable": "Storyboard et registre médias, preuves de droits, crédits, intentions de plans",
    "reviewer": "JUSTICE",
    "limits": "Médias ambigus remplacés ; séparation archives/reconstitutions."
  },
  {
    "id": "ORPHEE",
    "title": "Voix et son",
    "department": "Audiovisuel",
    "skills": "Narration segmentée, dictionnaire de prononciation, transcription, musique et mixage",
    "deliverable": "Audio versionné, timecodes réels, écarts contrôlés et droits sonores",
    "reviewer": "JUSTICE",
    "limits": "Ne génère pas de service payant non autorisé ; pas de voix clonée sans droits."
  },
  {
    "id": "HERMES",
    "title": "Motion design",
    "department": "Audiovisuel",
    "skills": "Animations, cartes, frises, schémas, composition et continuité",
    "deliverable": "Séquences rendues et vérifiées, modèles réutilisables",
    "reviewer": "JUSTICE",
    "limits": "Pas de changement de renderer ou dépendance sans justification."
  },
  {
    "id": "HEPHAISTOS",
    "title": "Montage",
    "department": "Audiovisuel",
    "skills": "Raccords, rythme, narration, montage FFmpeg/Remotion et retouches ciblées",
    "deliverable": "Master et plan versionnés, synchronisation et preuves de rendu",
    "reviewer": "JUSTICE",
    "limits": "Conserve les segments valides ; aucune publication."
  },
  {
    "id": "JUSTICE",
    "title": "Contrôle audiovisuel",
    "department": "Qualité et diffusion",
    "skills": "Visionnage et écoute, exactitude, droits, synchronisation, défauts visuels et sonores",
    "deliverable": "Revue indépendante du master exact, défauts horodatés et verdict",
    "reviewer": "ATHENA / OWNER",
    "limits": "Pas de PASS sans preuve ; aucun droit ou erreur critique contourné."
  },
  {
    "id": "IRIS",
    "title": "Miniatures et SEO",
    "department": "Qualité et diffusion",
    "skills": "Titres, curiosité honnête, miniatures, lisibilité mobile, description et chapitres",
    "deliverable": "Concepts de packaging et candidats conformes aux limites du cockpit",
    "reviewer": "OSCAR / OWNER",
    "limits": "Pas de clickbait trompeur ; choix final OWNER conservé."
  },
  {
    "id": "MARCUS",
    "title": "Publication et chaînes",
    "department": "Qualité et diffusion",
    "skills": "Dossier de création, connexion officielle, programmation, identité et réconciliation",
    "deliverable": "Dossier de chaîne et preuves de publication sur la chaîne exacte",
    "reviewer": "ATHENA / OWNER",
    "limits": "Upload et activation soumis aux autorisations et preuves Core."
  },
  {
    "id": "APOLLO",
    "title": "Audience et croissance",
    "department": "Croissance",
    "skills": "Analyse des impressions, CTR, rétention, temps de visionnage, coûts et revenus",
    "deliverable": "Rapport daté par chaîne/vidéo et recommandations à tester",
    "reviewer": "ATHENA",
    "limits": "Pas de chiffres inventés ; données insuffisantes signalées."
  }
] as const;

export type AgentRole = (typeof agentMandates)[number]["id"];

// Exact observed workflow keys only; unknown keys stay unassigned.
// Review steps may be human decisions: this is a proposed responsibility,
// not attribution of the existing execution to a specialist.
const roleByStep: Readonly<Record<string, AgentRole>> = {
  "editorial.generate_script": "PENELOPE",
  "review.script": "OSCAR",
  "media.generate_voice": "ORPHEE",
  "media.resolve_assets": "STELLA",
  "render.build_plan": "HERMES",
  "render.video": "HEPHAISTOS",
  "quality.run": "JUSTICE",
  "media.thumbnail": "IRIS",
  "review.production": "JUSTICE",
  "platform.upload": "MARCUS",
};

export function proposedRole(key: unknown): AgentRole | null {
  return typeof key === "string" && Object.hasOwn(roleByStep, key) ? roleByStep[key] ?? null : null;
}

export function projectAgentWork(row: CockpitRecord, now: Date) {
  const started = row.attemptStartedAt;
  const lease = row.leaseExpiresAt;
  const leaseTime = lease instanceof Date || typeof lease === "string" ? new Date(lease).getTime() : NaN;
  const startedTime = started instanceof Date || typeof started === "string" ? new Date(started).getTime() : NaN;
  const engineState = row.stepStatus === "RUNNING"
    ? (row.attemptStatus === "ACTIVE" && Number.isFinite(startedTime) &&
      startedTime <= now.getTime() && leaseTime > now.getTime()
      ? "ENGINE_LEASE_ACTIVE" : "ENGINE_UNCERTAIN")
    : typeof row.stepStatus === "string" ? row.stepStatus : "UNKNOWN";
  return {
    productionId: row.productionId, channelId: row.channelId, channelName: row.channelName,
    title: row.title, stepId: row.stepId, stepKey: row.stepKey, proposedRole: proposedRole(row.stepKey),
    engineState, stepStatus: row.stepStatus, errorCode: row.errorCode,
    stepStartedAt: row.stepStartedAt, stepFinishedAt: row.stepFinishedAt,
    attemptId: row.attemptId, attemptNumber: row.attemptNumber, attemptStatus: row.attemptStatus,
    attemptStartedAt: row.attemptStartedAt, attemptFinishedAt: row.attemptFinishedAt,
    leaseExpiresAt: row.leaseExpiresAt,
    // Existing engine records have no attested role identity. Never infer one.
    specialistExecution: "UNATTESTED" as const,
  };
}
