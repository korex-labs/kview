import React from "react";
import { createPortal } from "react-dom";
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useSensor, useSensors, type Modifier } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS, getEventCoordinates } from "@dnd-kit/utilities";
import { Box, ButtonBase, Menu, MenuItem, Typography, type BoxProps } from "@mui/material";
import { useForkRef } from "@mui/material/utils";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";

type Props = {
  title: string;
  listId?: string;
  itemId?: string;
  itemIds?: string[];
  onMove?: (fromId: string, toId: string) => void;
  children?: React.ReactNode;
};

type Move = Required<Omit<Props, "children">>;
const sortId = (list: string, item: string) => JSON.stringify([list, item]);
const nearPointer: Modifier = ({ transform, activatorEvent, activeNodeRect }) => {
  const point = activatorEvent && getEventCoordinates(activatorEvent);
  return point && activeNodeRect ? { ...transform, x: transform.x + point.x - activeNodeRect.left + 12,
    y: transform.y + point.y - activeNodeRect.top + 12 } : transform;
};

// Read the initiating header's current callback and membership at release, not its pointer-down snapshot.
const ArmContext = React.createContext<((read: () => Move | null) => void) | null>(null);

export function SettingsSortList({ children }: { children: React.ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const source = React.useRef<(() => Move | null) | null>(null);
  const [drag, setDrag] = React.useState<Move | null>(null);
  const arm = React.useCallback((read: () => Move | null) => { source.current = read; }, []);
  const ids = React.useMemo(() => drag?.itemIds.map(id => sortId(drag.listId, id)) ?? [], [drag]);
  React.useEffect(() => {
    if (!drag) return;
    // The sensor cancels on document; the Settings shortcut listens on window.
    const consumeEscape = (event: KeyboardEvent) => { if (event.key === "Escape") event.preventDefault(); };
    document.addEventListener("keydown", consumeEscape, true);
    return () => document.removeEventListener("keydown", consumeEscape, true);
  }, [drag]);
  function clear() { source.current = null; setDrag(null); }
  return <ArmContext.Provider value={arm}><DndContext sensors={sensors} collisionDetection={pointerWithin}
    accessibility={{ screenReaderInstructions: { draggable: "Activate the move button to choose a position." } }}
    onDragStart={() => setDrag(source.current?.() ?? null)} onDragCancel={clear}
    onDragEnd={({ active, over }) => {
      const current = source.current?.();
      clear();
      if (!current || !over || active.id !== sortId(current.listId, current.itemId) || active.id === over.id) return;
      const to = current.itemIds.find(id => sortId(current.listId, id) === over.id);
      if (to !== undefined) current.onMove(current.itemId, to);
    }}>
    <SortableContext items={ids} strategy={verticalListSortingStrategy}>{children}</SortableContext>
    {createPortal(<DragOverlay modifiers={[nearPointer]} dropAnimation={null} style={{ pointerEvents: "none", width: "max-content", height: "auto" }}>
      {drag && <Box data-testid="settings-drag-overlay" aria-hidden sx={{ typography: "subtitle2", bgcolor: "background.paper", color: "text.primary",
        border: 1, borderColor: "primary.main", borderRadius: 1, px: 1, py: 0.5, boxShadow: 4, maxWidth: "65vw", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{drag.title}</Box>}
    </DragOverlay>, document.body)}
  </DndContext></ArmContext.Provider>;
}

type Sortable = ReturnType<typeof useSortable>;
const CardContext = React.createContext<(Pick<Sortable, "listeners" | "setActivatorNodeRef"> & { id: string }) | null>(null);

export function SettingsSortCard({ itemId, listId, children, ref, style, sx, ...props }: BoxProps & { itemId: string; listId: string }) {
  const id = sortId(listId, itemId);
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging, transform, transition } = useSortable({ id });
  const combinedRef = useForkRef(setNodeRef, ref);
  return <Box {...props} ref={combinedRef} data-placeholder={isDragging || undefined}
    style={{ ...style, transform: CSS.Translate.toString(transform) ?? style?.transform, transition: transition ?? style?.transition }}
    sx={[...(Array.isArray(sx) ? sx : [sx]), isDragging && { outline: "2px dashed", outlineColor: "primary.main", bgcolor: "action.hover", "& > *": { visibility: "hidden" } }]}>
    <CardContext.Provider value={{ id, setActivatorNodeRef, listeners }}>{children}</CardContext.Provider>
  </Box>;
}

export default function SettingsItemHeader({ title, listId, itemId, itemIds, onMove, children }: Props) {
  const handle = React.useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = React.useState(false);
  const arm = React.useContext(ArmContext);
  const card = React.useContext(CardContext);
  const sortable = Boolean(onMove && listId && itemId && itemIds && itemIds.length > 1 && itemIds.includes(itemId));
  const activator = sortable && card?.id === sortId(listId!, itemId!) ? card : null;
  const handleRef = useForkRef(handle, activator?.setActivatorNodeRef);
  const current = React.useRef<Move | null>(null);
  React.useLayoutEffect(() => {
    current.current = sortable ? { title, listId: listId!, itemId: itemId!, itemIds: itemIds!, onMove: onMove! } : null;
    return () => { current.current = null; };
  }, [sortable, title, listId, itemId, itemIds, onMove]);
  return <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.75 }}>
    {sortable ? <>
      <ButtonBase ref={handleRef} type="button" data-list-id={listId} data-item-id={itemId} aria-label={`Move ${title}`} aria-haspopup="menu"
        aria-expanded={choosing} title="Drag or choose a position" onClick={() => setChoosing(true)}
        onPointerDown={(event) => {
          if (activator && arm) { arm(() => current.current); activator.listeners?.onPointerDown(event); }
        }}
        sx={{ flex: "1 1 auto", justifyContent: "flex-start", gap: 0.5, cursor: "grab", typography: "subtitle2", touchAction: "none",
          "&.Mui-focusVisible": { outline: "2px solid currentColor" } }}>
        <DragIndicatorIcon fontSize="small" />{title}
      </ButtonBase>
      {choosing && <Menu open anchorEl={handle.current} onClose={() => setChoosing(false)}
        slotProps={{ list: { "aria-label": `Move ${title} to position` }, paper: { sx: { maxHeight: "50vh" } } }}>
        {itemIds!.map((id, index) => <MenuItem key={id} selected={id === itemId} onClick={() => {
          setChoosing(false);
          if (id !== itemId) onMove!(itemId!, id);
        }}>Position {index + 1}</MenuItem>)}
      </Menu>}
    </> : <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>{title}</Typography>}
    {children}
  </Box>;
}
