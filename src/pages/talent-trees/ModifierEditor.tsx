/**
 * The talent node inspector's game-data controls: the discipline picker and the
 * structured modifier list (flag, stat, scale, value, conditions). Each
 * modifier and condition is an {@link EntityFieldsForm}, so the controls match
 * the Data Tables and Workbench forms. Option lists come from the Registry.
 */

import { Plus, Trash2 } from "lucide-react";
import { DecimalInput } from "@/components/DecimalInput";
import { type EntityField, EntityFieldsForm } from "@/components/data-tables/EntityFieldsForm";
import { TagsInput } from "@/components/data-tables/TagsInput";
import { TagsSelect } from "@/components/data-tables/TagsSelect";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEnumValues, useRegistry } from "@/lib/registry";
import {
  condValueKind,
  defaultCondValue,
  flagStage,
  newCondition,
  newModifier,
  normalizeTag,
  SCRIPT_ONLY_FLAGS,
  type TalentCondition,
  type TalentModifier,
  takesScaleAndValue,
  withFlag,
} from "@/lib/talentModifiers";

// Radix Select reserves "" for "no selection", so an explicit "none" choice
// needs a sentinel that maps back to "".
const NONE = "__none";

/** A select whose first option clears the value to "". */
export function NoneableSelect({
  id,
  value,
  options,
  noneLabel,
  onChange,
}: {
  id?: string;
  value: string;
  options: string[];
  noneLabel: string;
  onChange: (v: string) => void;
}) {
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{noneLabel}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// Where the export puts the modifier (the game picks the stage from the flag).
const STAGE_LABEL = {
  baseModifiers: "baseModifiers (Preflight)",
  outgoing: "outgoing.modifiers",
  incoming: "incoming.modifiers",
} as const;

/**
 * Edits a node's modifier list. `onChange(next, soft)`: soft edits (typing,
 * field changes) coalesce into one undo step; adding or removing a modifier
 * is its own step.
 */
export function ModifierList({
  modifiers,
  gameTags,
  onChange,
}: {
  modifiers: TalentModifier[];
  /** Tags game data already uses, offered in tag conditions. */
  gameTags: string[];
  onChange: (next: TalentModifier[], soft: boolean) => void;
}) {
  const allMods = useEnumValues("combatMods");
  const set = (i: number, m: TalentModifier) =>
    onChange(
      modifiers.map((x, j) => (j === i ? m : x)),
      true,
    );

  return (
    <div className="grid gap-3">
      {modifiers.map((m, i) => {
        // Script-only flags stay listed only on a modifier that already uses
        // one (from a hand edit), so it still displays.
        const modOptions = allMods.filter((f) => !SCRIPT_ONLY_FLAGS.has(f) || f === m.mod);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: modifiers have no ids; order is their identity.
          <div key={i} className="grid gap-2 rounded-md border p-2">
            <div className="flex items-center gap-2">
              <span className="flex-1 text-muted-foreground text-xs">
                {m.mod ? `→ ${STAGE_LABEL[flagStage(m.mod)]}` : "Pick a flag"}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Remove modifier ${i + 1}`}
                title="Remove modifier"
                onClick={() =>
                  onChange(
                    modifiers.filter((_, j) => j !== i),
                    false,
                  )
                }
              >
                <Trash2 />
              </Button>
            </div>
            <EntityFieldsForm<TalentModifier>
              fill
              idPrefix={`tt-mod${i}`}
              fields={modifierFields(m, modOptions, `tt-mod${i}`, gameTags)}
              value={m}
              onChange={(next) => set(i, next.mod === m.mod ? next : withFlag(next, next.mod))}
            />
          </div>
        );
      })}
      <div>
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={() => onChange([...modifiers, newModifier()], false)}
        >
          <Plus className="size-3.5" /> Add modifier
        </Button>
      </div>
    </div>
  );
}

function modifierFields(
  m: TalentModifier,
  modOptions: string[],
  idPrefix: string,
  gameTags: string[],
): EntityField<TalentModifier>[] {
  const fields: EntityField<TalentModifier>[] = [
    { key: "mod", label: "Flag", kind: "select", options: modOptions, full: true },
  ];
  if (m.mod === "CREATURE_STAT")
    fields.push({ key: "stat", label: "Stat", kind: "select", optionsFrom: "creatureStats" });
  // Switch flags (restraints) read neither, so the fields are hidden; withFlag
  // clears them when the flag changes.
  if (takesScaleAndValue(m.mod)) {
    fields.push(
      {
        key: "scale",
        label: "Scale",
        kind: "custom",
        render: ({ value, setValue }) => (
          <ScaleSelect value={value as string} onChange={(v) => setValue(v)} />
        ),
      },
      {
        key: "value",
        label: "Value",
        kind: "custom",
        render: ({ value, setValue }) => (
          <DecimalInput value={value as number} onValue={(n) => setValue(n)} />
        ),
      },
    );
  }
  fields.push({
    key: "conditions",
    label: "Conditions (all must pass)",
    kind: "custom",
    full: true,
    render: ({ value, setValue }) => (
      <ConditionList
        conditions={value as TalentCondition[]}
        idPrefix={`${idPrefix}-cond`}
        gameTags={gameTags}
        onChange={(c) => setValue(c)}
      />
    ),
  });
  return fields;
}

function ScaleSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const scales = useEnumValues("modScales");
  return <NoneableSelect value={value} options={scales} noneLabel="None" onChange={onChange} />;
}

function ConditionList({
  conditions,
  idPrefix,
  gameTags,
  onChange,
}: {
  conditions: TalentCondition[];
  idPrefix: string;
  gameTags: string[];
  onChange: (next: TalentCondition[]) => void;
}) {
  return (
    <div className="grid gap-2">
      {conditions.map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: conditions have no ids; order is their identity.
        <div key={i} className="grid gap-1 rounded border border-dashed p-1.5">
          <ConditionForm
            condition={c}
            idPrefix={`${idPrefix}${i}`}
            gameTags={gameTags}
            onChange={(next) => onChange(conditions.map((x, j) => (j === i ? next : x)))}
          />
          <div>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-destructive text-xs"
              onClick={() => onChange(conditions.filter((_, j) => j !== i))}
            >
              Remove condition
            </Button>
          </div>
        </div>
      ))}
      <div>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => onChange([...conditions, newCondition()])}
        >
          <Plus className="size-3" /> Add condition
        </Button>
      </div>
    </div>
  );
}

function ConditionForm({
  condition,
  idPrefix,
  gameTags,
  onChange,
}: {
  condition: TalentCondition;
  idPrefix: string;
  gameTags: string[];
  onChange: (next: TalentCondition) => void;
}) {
  const { registry } = useRegistry();
  const subjects = useEnumValues("condSubjects");
  const shape = condValueKind(condition.kind);

  const fields: EntityField<TalentCondition>[] = [
    {
      key: "kind",
      label: "Kind",
      kind: "custom",
      // A new kind resets the value, since each kind takes a different shape.
      render: () => (
        <NoneableSelect
          value={condition.kind}
          options={registry.modConditions.map((e) => e.value)}
          noneLabel="Pick a kind"
          onChange={(kind) => onChange({ ...condition, kind, value: defaultCondValue(kind) })}
        />
      ),
    },
    {
      key: "subject",
      label: "Subject",
      kind: "custom",
      render: ({ value, setValue }) => (
        <NoneableSelect
          value={value as string}
          options={subjects}
          noneLabel="Pick a subject"
          onChange={(v) => setValue(v)}
        />
      ),
    },
  ];
  if (shape?.type === "list") {
    fields.push({
      key: "value",
      label: "Any of",
      kind: "custom",
      full: true,
      render: ({ value, setValue }) =>
        shape.tags ? (
          // Tags are free strings in the game: suggest the Registry's combat
          // tags plus those game data uses, and allow any other (the export
          // warns on one nothing uses yet). New tags aren't added to the Registry.
          <TagsSelect
            value={(value as string[]) ?? []}
            options={[
              ...new Set([
                ...(shape.from ? registry[shape.from] : []).map((e) => e.value),
                ...gameTags,
              ]),
            ].sort()}
            onCreateOption={() => {}}
            normalize={normalizeTag}
            createHint="A tag nothing in the game data uses yet"
            onChange={(next) => setValue(next)}
          />
        ) : shape.from ? (
          <TagsSelect
            value={(value as string[]) ?? []}
            options={registry[shape.from].map((e) => e.value)}
            onChange={(next) => setValue(next)}
          />
        ) : (
          <TagsInput
            value={(value as string[]) ?? []}
            placeholder="Effect id…"
            onChange={(next) => setValue(next)}
          />
        ),
    });
  } else if (shape?.type === "number") {
    fields.push({
      key: "value",
      label: shape.hint,
      kind: "custom",
      full: true,
      render: ({ value, setValue }) => (
        <DecimalInput value={(value as number) ?? 0} onValue={(n) => setValue(n)} />
      ),
    });
  }

  return (
    <>
      <EntityFieldsForm<TalentCondition>
        fill
        idPrefix={idPrefix}
        fields={fields}
        value={condition}
        onChange={onChange}
      />
      {/* The game has no default subject (DEC-55), and export refuses a
          condition without one. */}
      {!condition.subject && (
        <p className="text-destructive text-xs">
          Subject is required: whose state the condition reads (CASTER or TARGET).
        </p>
      )}
    </>
  );
}
