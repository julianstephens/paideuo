import { lazy, Suspense, type ComponentType } from "react";
import { Notice } from "./ui";

// Keep secondary screens out of the initial route graph without hiding the
// already-rendered parent workspace while the new component is loading.
export const lazyWorkspace = <P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  label: string,
) => {
  const Content = lazy(load);
  return (props: P) => (
    <Suspense fallback={<Notice role="status">{label}</Notice>}>
      <Content {...props} />
    </Suspense>
  );
};
