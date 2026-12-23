import { invoke } from "@tauri-apps/api/core";
import type { EntityField } from "@/components/data-tables/EntityEditDialog";
import { bumpEntityVersion } from "@/lib/entities/dataVersion";

export type Item = {
  id: string;
  name: string;
  sprite: string;
  script: string;
  description: string;
  itemTags: string[];
  /** How the game casts the item as an ability (combat E11-1): AP cost, range,
   *  radius and area shape. Only thrown items set them; absent means a free use
   *  that reaches any creature. */
  cost?: number;
  range?: number;
  radius?: number;
  shape?: string;
};

export type ItemDrop = {
  id: string;
  rarity: string;
  value: number;
  minLevel?: number;
  maxLevel?: number;
  biomes: string[];
  dropChance?: number;
};

// One table row = an item joined with its loot/economy entry from itemDropTable.
export type ItemRow = Item &
  Omit<ItemDrop, "id"> & {
    /** Drop-entry fields the editor doesn't model, kept apart from the item's so
     *  the save returns each to the file it came from. */
    dropExtras?: Record<string, unknown>;
    /** The item's own fields that share a name with a drop field (say, a `value` in
     *  items.json), set aside because the row shows the drop's. */
    shadowedItemFields?: Record<string, unknown>;
  };

const DROP_FIELDS = ["rarity", "value", "minLevel", "maxLevel", "biomes", "dropChance"];

// Defaults for an item that has no itemDropTable entry yet (e.g. kittycards).
// Editing + saving such a row creates its drop entry. Exported so the Workbench
// creation core can seed a brand-new item's drop fields from the same defaults.
export const DEFAULT_DROP: Omit<ItemDrop, "id"> = {
  rarity: "COMMON",
  value: 0,
  minLevel: 0,
  maxLevel: 0,
  biomes: [],
};

// Load + join the two sources. Module scope = stable reference for the table.
export async function loadItemRows(): Promise<ItemRow[]> {
  const [items, drops] = await Promise.all([
    invoke<Item[]>("get_items"),
    invoke<ItemDrop[]>("get_item_drops"),
  ]);
  const dropById = new Map(drops.map((d) => [d.id, d]));
  return items.map((item) => {
    const drop = dropById.get(item.id) ?? DEFAULT_DROP;
    const {
      id: _id,
      rarity,
      value,
      minLevel,
      maxLevel,
      biomes,
      dropChance,
      ...dropExtras
    } = drop as ItemDrop;
    const shadowedItemFields = Object.fromEntries(
      Object.entries(item).filter(([key]) => DROP_FIELDS.includes(key)),
    );
    return {
      ...item,
      rarity,
      value,
      minLevel,
      maxLevel,
      biomes,
      dropChance,
      dropExtras,
      shadowedItemFields,
    };
  });
}

// Split the joined row back into its two records and write each.
export async function saveItemRow(row: ItemRow): Promise<void> {
  // Everything that isn't the drop entry's belongs to the item, including fields the
  // editor doesn't model.
  const {
    rarity,
    value,
    minLevel,
    maxLevel,
    biomes,
    dropChance,
    dropExtras,
    shadowedItemFields,
    ...rest
  } = row;
  const item: Item = { ...rest, ...shadowedItemFields };
  if (!item.shape) delete item.shape;
  const itemDrop: ItemDrop = {
    ...dropExtras,
    id: row.id,
    rarity,
    value,
    minLevel,
    maxLevel,
    biomes,
    // Only carry dropChance when present (the "junk" catch-all uses it).
    ...(dropChance != null ? { dropChance } : {}),
  };
  await invoke("save_item", { item });
  await invoke("save_item_drop", { itemDrop });
  // Notify open lists/panes watching the joined row's two sources to re-fetch.
  bumpEntityVersion("items");
  bumpEntityVersion("itemDrops");
}

// SINGLE SOURCE OF TRUTH for the item edit schema (the joined ItemRow).
// Consumed by both the Data Tables page (ItemsDataTable) and the Workbench DATA
// pane. The split into two records on save lives in `saveItemRow`. Rarity, item
// tags, and biome choices come from the Registry (see src/lib/registry).
export const ITEM_FIELDS: EntityField<ItemRow>[] = [
  { key: "id", label: "ID", kind: "text", readOnly: true },
  { key: "name", label: "Name", kind: "text" },
  { key: "sprite", label: "Sprite", kind: "sprite" },
  { key: "rarity", label: "Rarity", kind: "select", optionsFrom: "rarities" },
  { key: "value", label: "Value", kind: "number" },
  { key: "minLevel", label: "Min Level", kind: "number" },
  { key: "maxLevel", label: "Max Level", kind: "number" },
  { key: "script", label: "Script", kind: "text" },
  { key: "cost", label: "AP Cost", kind: "number", step: "any" },
  { key: "range", label: "Range", kind: "number" },
  { key: "radius", label: "Radius", kind: "number" },
  { key: "shape", label: "Shape", kind: "select", optionsFrom: "abilityShapes" },
  { key: "description", label: "Description", kind: "textarea", full: true },
  { key: "itemTags", label: "Item Tags", kind: "tags", optionsFrom: "itemTags", full: true },
  { key: "biomes", label: "Biomes", kind: "tags", optionsFrom: "biomes", full: true },
];
