/** Types partagés serveur/client pour la modification de site (aucun import serveur ici). */
export type EditChange = {
  index: number;
  op: string;
  label: string;
  before: string | null;
  after: string | null;
  editable: boolean;
};

export type EditProposal = {
  id: string;
  request: string;
  summary: string;
  changes: EditChange[];
  unsupported: string[];
  createdAt: string;
};

export type EditHistoryItem = { id: string; applied: boolean; request: string; createdAt: string };

export type SiteVersion = { id: string; source: string; note: string | null; createdBy: string | null; createdAt: string };

export type SitePhoto = { url: string; alt: string; kind: string };
