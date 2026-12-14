import React from "react";
import { Box } from "@mui/material";
import { GridOverlay } from "@mui/x-data-grid";
import type { ApiError } from "../../api";
import { useConnectionState } from "../../connectionState";
import AccessDeniedState from "./AccessDeniedState";
import { AppButton } from "./AppActions";
import EmptyState from "./EmptyState";
import ErrorState from "./ErrorState";

type ListStateOverlayProps = {
  error: ApiError | null;
  emptyMessage: string;
  onClearFilter?: () => void;
  rowCount?: number;
  filter?: string;
  resourceLabel?: string;
  accessDenied?: boolean;
};

export default function ListStateOverlay({
  error,
  emptyMessage,
  onClearFilter,
  rowCount = 0,
  filter = "",
  resourceLabel,
  accessDenied,
}: ListStateOverlayProps) {
  const { health } = useConnectionState();
  const offline = health === "unhealthy";
  const isAccessDenied = accessDenied || error?.status === 401 || error?.status === 403;
  const status = error?.status === 401 ? 401 : 403;
  const hasFilter = filter.trim() !== "";
  const showError = !!error && !offline;
  const isFilteredEmpty = !showError && !isAccessDenied && rowCount > 0 && hasFilter;
  const message = isFilteredEmpty
    ? `No ${resourceLabel || "resources"} match the current filter.`
    : offline ? "Connection lost. The list is unavailable." : emptyMessage;
  return (
    <GridOverlay sx={{ p: 2, alignItems: "flex-start", justifyContent: "flex-start" }}>
      <Box sx={{ maxWidth: 520 }}>
        {isAccessDenied ? (
          <AccessDeniedState status={status} resourceLabel={resourceLabel} />
        ) : showError ? (
          <ErrorState message={error.message} />
        ) : (
          <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 1 }}>
            <EmptyState message={message} />
            {isFilteredEmpty && onClearFilter && (
              <AppButton variant="text" onClick={onClearFilter}>Clear filter</AppButton>
            )}
          </Box>
        )}
      </Box>
    </GridOverlay>
  );
}
