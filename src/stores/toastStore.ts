import { create } from "zustand";

export type ToastVariant = "info" | "success" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  variant: ToastVariant;
  title: string;
  description?: string;
  action?: ToastAction;
  durationMs: number;
}

export interface PushToastInput {
  variant?: ToastVariant;
  title: string;
  description?: string;
  action?: ToastAction;
  durationMs?: number;
}

interface ToastState {
  toasts: ToastItem[];
  pushToast: (input: PushToastInput) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
}

let toastSeq = 0;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],

  pushToast: (input) => {
    const id = `toast-${++toastSeq}`;
    const item: ToastItem = {
      id,
      variant: input.variant ?? "info",
      title: input.title,
      description: input.description,
      action: input.action,
      durationMs: input.durationMs ?? (input.variant === "error" ? 6500 : 4000),
    };
    set((state) => ({
      toasts: [...state.toasts.slice(-4), item],
    }));
    return id;
  },

  dismissToast: (id) => {
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
  },

  clearToasts: () => {
    set({ toasts: [] });
  },
}));
