"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * True for the read-only administrator (ADMIN_READONLY): forms and action buttons render
 * nothing. Only presentation — the server refuses every action for that role anyway.
 */
const ReadOnlyContext = createContext(false);

export function ReadOnlyProvider({ value, children }: { value: boolean; children: ReactNode }) {
  return <ReadOnlyContext value={value}>{children}</ReadOnlyContext>;
}

export function useReadOnly(): boolean {
  return useContext(ReadOnlyContext);
}
