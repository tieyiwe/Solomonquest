/**
 * Browser page translators (Chrome/Edge "Translate this page", extensions)
 * wrap text in their own <font> elements. When React later updates that text
 * it tries to remove/insert nodes that are no longer where it left them and
 * throws "Failed to execute 'removeChild' on 'Node'", blanking the page.
 * This makes those two DOM calls tolerant of moved nodes, the widely used
 * workaround from facebook/react#11538. It changes nothing when no
 * translator is active.
 */
export function installTranslateGuard() {
  if (typeof Node !== "function" || !Node.prototype) return;
  const proto = Node.prototype as Node & { __sqGuard?: boolean };
  if (proto.__sqGuard) return;
  proto.__sqGuard = true;

  const removeChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode !== this) return child;
    return removeChild.call(this, child) as T;
  };

  const insertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, ref: Node | null): T {
    if (ref && ref.parentNode !== this) return node;
    return insertBefore.call(this, node, ref) as T;
  };
}
