import { uiComponentRegistry } from './UiComponentRegistry';
import type { RenderContext, UiComponentRenderer } from './UiComponentRegistry';
import type { WindowNativeNode, WindowUiEvent, WindowUiNodePatch, WindowUiStyle } from './types';
import { toIterable } from './toIterable';

// Components that access external resources or escape the application window are not exposed.
const components = new Set([
    'alert', 'animation', 'avatar', 'badge', 'breadcrumb', 'breadcrumb-item', 'button',
    'button-group', 'card', 'carousel', 'carousel-item', 'checkbox', 'color-picker',
    'details', 'divider', 'dropdown', 'format-bytes', 'format-date',
    'format-number', 'icon', 'icon-button', 'image-comparer', 'input', 'menu', 'menu-item',
    'menu-label', 'option', 'progress-bar', 'progress-ring', 'qr-code', 'radio',
    'radio-button', 'radio-group', 'range', 'rating', 'relative-time', 'select', 'skeleton',
    'spinner', 'split-panel', 'switch', 'tab', 'tab-group', 'tab-panel', 'tag', 'textarea',
    'tooltip', 'tree', 'tree-item', 'visually-hidden',
]);

const allowedAttributes = new Set((
    'slot title variant size caret disabled loading outline pill circle type name value label initials shape ' +
    'pulse loop navigation pagination autoplay autoplay-interval slides-per-page slides-per-move orientation ' +
    'mouse-dragging checked indeterminate required help-text format inline no-format-toggle hoist opacity ' +
    'uppercase swatches open summary no-header vertical placement contained stay-open-on-select distance ' +
    'skidding sync unit display date weekday era year month day hour minute second time-zone-name time-zone ' +
    'hour-format no-grouping currency currency-display minimum-integer-digits minimum-fraction-digits ' +
    'maximum-fraction-digits minimum-significant-digits maximum-significant-digits position filled clearable ' +
    'placeholder readonly password-toggle password-visible no-spin-buttons pattern minlength maxlength min max ' +
    'step autocapitalize autocorrect autocomplete enterkeyhint spellcheck inputmode indeterminate ' +
    'multiple max-options-visible precision numeric effect position-in-pixels primary snap snap-threshold ' +
    'activation no-scroll-controls fixed-scroll-controls panel active closable rows resize removable content ' +
    'trigger selection expanded selected lazy fill background radius error-correction tooltip play delay ' +
    'direction duration easing end-delay iterations iteration-start playback-rate countdown'
).split(' '));
const inputTypes = new Set(['date', 'datetime-local', 'email', 'number', 'password', 'search', 'tel', 'text', 'time', 'url']);

export function applyNativeTheme(element: HTMLElement): void {
    element.classList.add('sentry-native-theme');
    const light = document.documentElement.dataset.sentryUiTheme === 'light';
    element.classList.toggle('sl-theme-light', light);
    element.classList.toggle('sl-theme-dark', !light);
}

function compatibilityStyle(style?: WindowUiStyle): WindowUiStyle {
    const result: WindowUiStyle = { ...style };
    result.className = `${result.className ?? ''} sentry-compat-control`.trim();
    const visual: Record<string, string> = {
        background: 'background', color: 'color', border: 'border', borderRadius: 'radius', padding: 'padding',
    };
    for (const [key, name] of Object.entries(visual)) {
        if (result[key] !== undefined) {
            result[`--sentry-control-${name}`] = result[key];
            delete result[key];
        }
    }
    return result;
}

export function validateNativeAttributes(element: HTMLElement, attributes: WindowNativeNode['attributes']): void {
    if (attributes == null) return;
    if (typeof attributes !== 'object' || Array.isArray(attributes)) throw new Error('Invalid native UI attributes');
    for (const [name, value] of Object.entries(attributes)) {
        if (!allowedAttributes.has(name) && !/^aria-[a-z][a-z0-9-]*$/.test(name)) {
            throw new Error(`Unsupported native UI attribute: ${name}`);
        }
        if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
            throw new Error(`Invalid native UI attribute value: ${name}`);
        }
        if (element.localName === 'sl-input' && name === 'type' && value !== null
            && (typeof value !== 'string' || !inputTypes.has(value))) {
            throw new Error(`Unsupported native UI input type: ${String(value)}`);
        }
    }
}

function applyAttributes(element: HTMLElement, attributes: WindowNativeNode['attributes']): void {
    validateNativeAttributes(element, attributes);
    if (attributes == null) return;
    for (const [name, value] of Object.entries(attributes)) {
        if (value === null || value === false) element.removeAttribute(name);
        else element.setAttribute(name, value === true ? '' : String(value));
    }
}

function eventDetail(event: Event): WindowUiEvent['detail'] {
    if (!(event instanceof CustomEvent) || !event.detail || typeof event.detail !== 'object') return undefined;
    const result: NonNullable<WindowUiEvent['detail']> = {};
    for (const [key, value] of Object.entries(event.detail)) {
        if (value === null || typeof value === 'string' || typeof value === 'boolean'
            || (typeof value === 'number' && Number.isFinite(value))) result[key] = value;
        else if (value instanceof HTMLElement) {
            const id = value.dataset.controlId;
            if (id) result[`${key}Id`] = id;
        }
    }
    return Object.keys(result).length ? result : undefined;
}

const renderer: UiComponentRenderer = {
    render(rawNode, ctx: RenderContext) {
        const node = rawNode as WindowNativeNode;
        if (typeof node.component !== 'string' || !components.has(node.component)) {
            throw new Error(`Unsupported native UI component: ${String(node.component)}`);
        }
        const element = document.createElement(`sl-${node.component}`);
        applyNativeTheme(element);
        element.dataset.controlType = 'native';
        if (node.compat) element.dataset.compatControl = 'true';
        if (node.id) element.dataset.controlId = node.id;
        if (node.component === 'icon' || node.component === 'icon-button') {
            element.setAttribute('library', 'system');
        }
        applyAttributes(element, node.attributes);
        if (node.text !== undefined) element.textContent = String(node.text);
        for (const child of toIterable(node.children)) element.appendChild(ctx.renderChild(child));
        ctx.applyStyle(element, node.compat ? compatibilityStyle(node.style) : node.style);
        ctx.registerNode(node.id, element);
        if (node.id) {
            for (const type of toIterable(node.events)) {
                if (!/^(click|dblclick|contextmenu|input|change|submit|focus|blur|sl-[a-z][a-z-]*)$/.test(type)) {
                    throw new Error(`Unsupported native UI event: ${type}`);
                }
                const dispatch = ctx.bindEvent(node.id, type);
                element.addEventListener(type === 'submit' ? 'keydown' : type, event => {
                    if (event.target !== element) return;
                    if (type === 'submit' && (!(event instanceof KeyboardEvent) || event.key !== 'Enter' || event.isComposing)) return;
                    const control = element as HTMLElement & { value?: unknown; checked?: boolean };
                    const value = typeof control.checked === 'boolean' ? control.checked : control.value;
                    const serializableValue = typeof value === 'string' || typeof value === 'boolean'
                        || (typeof value === 'number' && Number.isFinite(value))
                        || (Array.isArray(value) && value.every(item => typeof item === 'string'))
                        ? value : undefined;
                    const position = event instanceof MouseEvent ? { x: event.clientX, y: event.clientY } : {};
                    dispatch({ value: serializableValue, detail: eventDetail(event), ...position });
                });
            }
        }
        return element;
    },
    patch(element, patch: WindowUiNodePatch, ctx: RenderContext) {
        applyAttributes(element, patch.attributes);
        if (patch.text !== undefined) element.textContent = patch.text;
        if (patch.children !== undefined) {
            element.replaceChildren(...toIterable(patch.children).map(child => ctx.renderChild(child)));
        }
        if (patch.value !== undefined) (element as HTMLElement & { value: string | number | boolean }).value = patch.value;
        if (patch.checked !== undefined) (element as HTMLElement & { checked: boolean }).checked = patch.checked;
        if (patch.style) ctx.applyStyle(element, element.dataset.compatControl === 'true' ? compatibilityStyle(patch.style) : patch.style);
        return true;
    },
};

uiComponentRegistry.register('native', renderer, (component: string, options: Omit<WindowNativeNode, 'type' | 'component'> = {}) => ({
    ...options,
    type: 'native',
    component,
}));
