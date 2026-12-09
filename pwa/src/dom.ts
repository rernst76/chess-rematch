/** Tiny DOM helpers shared by the screens. */

export type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const present = (children: Child[]) => children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false);

/** Replace an element's children, skipping empty slots. */
export function fill(el: HTMLElement, ...children: Child[]) {
  el.replaceChildren(...present(children));
}
