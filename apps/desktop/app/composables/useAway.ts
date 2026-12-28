import { onScopeDispose, type Ref, watch } from "vue";

/** Closes a small menu with Esc or a press outside of what `selector` names. */
export function useAway(open: Ref<boolean>, selector: string): void {
  const away = (e: Event): void => {
    if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target instanceof Element && e.target.closest(selector))) open.value = false;
  };
  const listen = (on: boolean) => {
    for (const e of ["pointerdown", "keydown"]) {
      if (on) window.addEventListener(e, away, true);
      else window.removeEventListener(e, away, true);
    }
  };
  watch(open, listen);
  onScopeDispose(() => listen(false));
}
