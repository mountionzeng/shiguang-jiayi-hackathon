let componentDefinition: any;
export async function loadComponentDefinition() {
  if (componentDefinition) return componentDefinition;
  const previous = (globalThis as any).Component;
  (globalThis as any).Component = (value: unknown) => { componentDefinition = value; };
  try { await import('../../miniprogram/components/article-editor/article-editor'); }
  finally { (globalThis as any).Component = previous; }
  return componentDefinition;
}
