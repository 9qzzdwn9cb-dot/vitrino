"use client";

import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";
import { createGroup, deleteGroup, setGroupMembers, updateGroup } from "@/app/(app)/equipe/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AgentGroup } from "@/lib/agents";

interface GroupsManagerProps {
  groups: AgentGroup[];
  allAgents: { id: string; name: string; displayName: string }[];
}

export function GroupsManager({ groups, allAgents }: GroupsManagerProps) {
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editSelectedAgentIds, setEditSelectedAgentIds] = useState<string[]>([]);

  const [deletingGroupId, setDeletingGroupId] = useState<string | null>(null);

  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");

  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);

  function startEdit(group: AgentGroup) {
    setResult(null);
    setDeletingGroupId(null);
    setEditingGroupId(group.id);
    setEditName(group.name);
    setEditDescription(group.description ?? "");
    setEditSelectedAgentIds(group.members.map((m) => m.id));
  }

  function cancelEdit() {
    setEditingGroupId(null);
    setEditName("");
    setEditDescription("");
    setEditSelectedAgentIds([]);
  }

  function handleSaveEdit(groupId: string) {
    setResult(null);
    startTransition(async () => {
      const resUpdate = await updateGroup(groupId, editName.trim(), editDescription.trim() || undefined);
      if (!resUpdate.ok) {
        setResult(resUpdate);
        return;
      }
      const resMembers = await setGroupMembers(groupId, editSelectedAgentIds);
      if (!resMembers.ok) {
        setResult(resMembers);
        return;
      }
      setResult({ ok: true, message: `Groupe « ${editName.trim()} » mis à jour.` });
      setEditingGroupId(null);
    });
  }

  function handleDelete(groupId: string) {
    setResult(null);
    startTransition(async () => {
      const res = await deleteGroup(groupId);
      setResult(res);
      setDeletingGroupId(null);
    });
  }

  function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setResult(null);
    startTransition(async () => {
      const res = await createGroup(newName.trim(), newDescription.trim() || undefined);
      setResult(res);
      if (res.ok) {
        setNewName("");
        setNewDescription("");
      }
    });
  }

  return (
    <div className="space-y-6">
      {result && (
        <p role="status" className={result.ok ? "text-sm text-emerald-700" : "text-sm text-destructive"}>
          {result.message}
        </p>
      )}

      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun groupe configuré.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {groups.map((group) => {
            const isEditing = editingGroupId === group.id;
            const isDeleting = deletingGroupId === group.id;

            if (isEditing) {
              return (
                <Card key={group.id} className="border-primary/50">
                  <CardHeader>
                    <CardTitle className="text-base">Modifier « {group.name} »</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor={`edit-name-${group.id}`}>Nom</Label>
                      <Input
                        id={`edit-name-${group.id}`}
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        disabled={pending}
                        maxLength={40}
                        required
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={`edit-desc-${group.id}`}>Description</Label>
                      <Input
                        id={`edit-desc-${group.id}`}
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                        disabled={pending}
                        maxLength={200}
                        placeholder="Optionnelle"
                      />
                    </div>

                    <div className="space-y-2">
                      <Label>Membres du groupe</Label>
                      <div className="space-y-1.5">
                        {allAgents.map((agent) => {
                          const isChecked = editSelectedAgentIds.includes(agent.id);
                          return (
                            <label
                              key={agent.id}
                              className="flex cursor-pointer items-center gap-2 rounded-md border p-2 text-sm hover:bg-muted/50"
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                disabled={pending}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setEditSelectedAgentIds([...editSelectedAgentIds, agent.id]);
                                  } else {
                                    setEditSelectedAgentIds(editSelectedAgentIds.filter((id) => id !== agent.id));
                                  }
                                }}
                                className="size-4 rounded border-input text-primary focus:ring-ring"
                              />
                              <span className="font-medium">{agent.displayName}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button
                        size="sm"
                        disabled={pending || editName.trim().length < 2}
                        onClick={() => handleSaveEdit(group.id)}
                      >
                        {pending ? "Enregistrement…" : "Enregistrer"}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={pending} onClick={cancelEdit}>
                        Annuler
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            }

            return (
              <Card key={group.id} className="flex flex-col justify-between">
                <CardHeader>
                  <CardTitle className="text-base">{group.name}</CardTitle>
                  {group.description && (
                    <p className="text-xs text-muted-foreground mt-0.5">{group.description}</p>
                  )}
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <span className="text-xs font-medium text-muted-foreground">Membres :</span>
                    {group.members.length > 0 ? (
                      <div className="flex flex-wrap gap-1 mt-1.5">
                        {group.members.map((member) => (
                          <Badge key={member.id} variant="secondary" className="text-xs">
                            {member.displayName}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground italic mt-1">Aucun membre</p>
                    )}
                  </div>

                  {isDeleting ? (
                    <div className="space-y-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3">
                      <p className="text-xs font-medium text-destructive">
                        Supprimer le groupe « {group.name} » ? Les agents ne seront pas supprimés.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={pending}
                          onClick={() => handleDelete(group.id)}
                        >
                          Confirmer
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          onClick={() => setDeletingGroupId(null)}
                        >
                          Annuler
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 border-t pt-3">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => startEdit(group)}
                      >
                        Modifier
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={pending}
                        onClick={() => {
                          setResult(null);
                          setDeletingGroupId(group.id);
                        }}
                      >
                        Supprimer
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Nouveau groupe</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="new-group-name">Nom</Label>
              <Input
                id="new-group-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="ex. Prospection"
                disabled={pending}
                maxLength={40}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-group-desc">Description (optionnelle)</Label>
              <Input
                id="new-group-desc"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="ex. Agents dédiés à l'acquisition locale"
                disabled={pending}
                maxLength={200}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={pending || newName.trim().length < 2}
            >
              {pending ? "Création…" : "Créer le groupe"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
