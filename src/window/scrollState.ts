type ScrollStep = { shadow: true } | { index: number; tagName: string; controlType: string | undefined; controlId: string | undefined };
type AppliedScroll = Map<HTMLElement, { top: number; left: number }>;

type ScrollPosition = {
    anchorId: string | null;
    anchorTag: string;
    anchorType: string | undefined;
    path: ScrollStep[];
    top: number;
    left: number;
};

function captureScrollPositions(root: HTMLElement): ScrollPosition[] {
    const positions: ScrollPosition[] = [];
    const elements: HTMLElement[] = [];
    const collect = (container: HTMLElement | ShadowRoot) => {
        for (const child of container.children) {
            if (!(child instanceof HTMLElement)) continue;
            elements.push(child);
            if (child.shadowRoot) collect(child.shadowRoot);
            collect(child);
        }
    };
    collect(root);
    for (const element of elements) {
        if (element.scrollTop === 0 && element.scrollLeft === 0) continue;

        const path: ScrollStep[] = [];
        let current: HTMLElement = element;
        while (current !== root && !current.dataset.controlId) {
            const parent: HTMLElement | ShadowRoot | null = current.parentElement
                ?? (current.getRootNode() instanceof ShadowRoot ? current.getRootNode() as ShadowRoot : null);
            if (!parent) break;
            path.push({
                index: Array.prototype.indexOf.call(parent.children, current),
                tagName: current.tagName,
                controlType: current.dataset.controlType,
                controlId: current.dataset.controlId,
            });
            if (parent instanceof ShadowRoot) {
                path.push({ shadow: true });
                current = parent.host as HTMLElement;
            } else {
                current = parent;
            }
        }
        positions.push({
            anchorId: current === root ? null : current.dataset.controlId ?? null,
            anchorTag: current.tagName,
            anchorType: current.dataset.controlType,
            path: path.reverse(),
            top: element.scrollTop,
            left: element.scrollLeft,
        });
    }
    return positions;
}

function restoreScrollPositions(root: HTMLElement, nodeMap: Map<string, HTMLElement>, positions: ScrollPosition[], previous?: AppliedScroll): AppliedScroll {
    const applied: AppliedScroll = new Map();
    for (const position of positions) {
        let element: HTMLElement | ShadowRoot | undefined = position.anchorId === null ? root : nodeMap.get(position.anchorId);
        if (element && (element.tagName !== position.anchorTag || element.dataset.controlType !== position.anchorType)) {
            continue;
        }
        for (const step of position.path) {
            if ('shadow' in step) {
                element = element instanceof HTMLElement ? element.shadowRoot ?? undefined : undefined;
                continue;
            }
            const child: Element | undefined = element?.children[step.index];
            if (!(child instanceof HTMLElement)
                || child.tagName !== step.tagName
                || child.dataset.controlType !== step.controlType
                || child.dataset.controlId !== step.controlId) {
                element = undefined;
                break;
            }
            element = child;
        }
        if (element instanceof HTMLElement) {
            const last = previous?.get(element);
            if (previous && ((last && (element.scrollTop !== last.top || element.scrollLeft !== last.left))
                || (!last && (element.scrollTop !== 0 || element.scrollLeft !== 0)))) continue;
            element.scrollTop = position.top;
            element.scrollLeft = position.left;
            applied.set(element, { top: element.scrollTop, left: element.scrollLeft });
        }
    }
    return applied;
}

export { captureScrollPositions, restoreScrollPositions };
