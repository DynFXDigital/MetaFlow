import { randomBytes } from 'crypto';
import * as vscode from 'vscode';

export const CAPABILITY_SEARCH_VIEW_TYPE = 'metaflow-capability-search';

export interface CapabilitySearchViewState {
    readonly query: string;
    readonly matchCount?: number;
    readonly status?: string;
    readonly busy?: boolean;
}

export interface CapabilitySearchResultsState {
    readonly matchCount?: number;
    readonly status?: string;
    readonly busy?: boolean;
}

export interface CapabilitySearchFocusOptions {
    /** Select the complete query after focusing. Defaults to true. */
    readonly select?: boolean;
}

export interface CapabilitySearchViewCallbacks {
    readonly onDidChangeQuery: (query: string) => void;
    readonly onDidClear: () => void;
    readonly onDidClose: () => void;
    readonly onDidFocusFirstResult: () => void;
    readonly onDidReady?: () => void;
    readonly onDidDispose?: () => void;
}

export function formatCapabilitySearchStatus(matchCount: number): string | undefined {
    if (matchCount === 0) {
        return 'No capabilities match this search';
    }
    if (matchCount > 200) {
        return `${matchCount} matches — expand a repository or refine your search`;
    }
    return undefined;
}

type CapabilitySearchInboundMessage =
    | { readonly type: 'ready' }
    | { readonly type: 'queryChanged'; readonly query: string }
    | { readonly type: 'clear' }
    | { readonly type: 'close' }
    | { readonly type: 'focusFirstResult' };

interface CapabilitySearchStateMessage {
    readonly type: 'state';
    readonly state: CapabilitySearchViewState;
}

interface CapabilitySearchFocusMessage {
    readonly type: 'focus';
    readonly select: boolean;
}

type CapabilitySearchOutboundMessage =
    | CapabilitySearchStateMessage
    | CapabilitySearchFocusMessage;

const INITIAL_STATE: CapabilitySearchViewState = Object.freeze({
    query: '',
    matchCount: undefined,
    status: undefined,
    busy: false,
});

/**
 * Owns the compact search control displayed alongside the Capabilities tree.
 *
 * The extension host remains authoritative for all state. The provider caches
 * the latest state and sends it again whenever VS Code recreates the webview.
 */
export class CapabilitySearchViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
    static readonly viewType = CAPABILITY_SEARCH_VIEW_TYPE;

    private state: CapabilitySearchViewState = INITIAL_STATE;
    private view: vscode.WebviewView | undefined;
    private viewReady = false;
    private pendingFocus:
        | { readonly select: boolean; readonly sequence: number }
        | undefined;
    private focusSequence = 0;
    private viewDisposables: vscode.Disposable[] = [];
    private disposed = false;

    constructor(private readonly callbacks: CapabilitySearchViewCallbacks) {}

    resolveWebviewView(webviewView: vscode.WebviewView): void {
        if (this.disposed) {
            return;
        }

        this.releaseView();
        this.view = webviewView;
        this.viewReady = false;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [],
        };
        webviewView.webview.html = renderCapabilitySearchHtml(createNonce());

        this.viewDisposables = [
            webviewView.webview.onDidReceiveMessage((message: unknown) => {
                this.handleMessage(webviewView, message);
            }),
            webviewView.onDidChangeVisibility(() => {
                if (this.view === webviewView && webviewView.visible) {
                    this.postState();
                    this.postPendingFocus();
                }
            }),
            webviewView.onDidDispose(() => {
                if (this.view === webviewView) {
                    this.releaseView();
                    this.callbacks.onDidDispose?.();
                }
            }),
        ];
    }

    getState(): CapabilitySearchViewState {
        return { ...this.state };
    }

    updateState(update: Partial<CapabilitySearchViewState>): void {
        if (this.disposed) {
            return;
        }

        const nextState = normalizeState({ ...this.state, ...update });
        if (statesEqual(this.state, nextState)) {
            return;
        }

        this.state = nextState;
        this.postState();
    }

    setQuery(query: string): void {
        this.updateState({ query });
    }

    setResults(results: CapabilitySearchResultsState): void {
        this.updateState(results);
    }

    /**
     * Shows and focuses the search view. Calls made before resolution are
     * remembered and delivered after the webview reports that it is ready.
     */
    focus(options: CapabilitySearchFocusOptions = {}): void {
        if (this.disposed) {
            return;
        }

        this.pendingFocus = {
            select: options.select ?? true,
            sequence: ++this.focusSequence,
        };
        this.view?.show(false);
        this.postPendingFocus();
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.pendingFocus = undefined;
        this.releaseView();
    }

    private handleMessage(webviewView: vscode.WebviewView, value: unknown): void {
        if (this.disposed || this.view !== webviewView) {
            return;
        }

        const message = parseInboundMessage(value);
        if (!message) {
            return;
        }

        switch (message.type) {
            case 'ready': {
                const firstReadyNotification = !this.viewReady;
                this.viewReady = true;
                this.postState();
                this.postPendingFocus();
                if (firstReadyNotification) {
                    this.callbacks.onDidReady?.();
                }
                break;
            }
            case 'queryChanged':
                this.callbacks.onDidChangeQuery(message.query);
                break;
            case 'clear':
                this.callbacks.onDidClear();
                break;
            case 'close':
                this.callbacks.onDidClose();
                break;
            case 'focusFirstResult':
                this.callbacks.onDidFocusFirstResult();
                break;
        }
    }

    private postState(): void {
        if (!this.viewReady) {
            return;
        }

        this.postMessage({
            type: 'state',
            state: { ...this.state },
        });
    }

    private postPendingFocus(): void {
        const view = this.view;
        const pendingFocus = this.pendingFocus;
        if (!this.viewReady || !view || !pendingFocus) {
            return;
        }

        void view.webview
            .postMessage({ type: 'focus', select: pendingFocus.select })
            .then(
                (delivered) => {
                    if (
                        this.view === view &&
                        this.pendingFocus?.sequence === pendingFocus.sequence
                    ) {
                        if (delivered) {
                            this.pendingFocus = undefined;
                        } else {
                            // A hidden webview can be between document instances. Its next
                            // ready message will retry the still-pending focus request.
                            this.viewReady = false;
                        }
                    }
                },
                () => {
                    if (
                        this.view === view &&
                        this.pendingFocus?.sequence === pendingFocus.sequence
                    ) {
                        this.viewReady = false;
                    }
                },
            );
    }

    private postMessage(message: CapabilitySearchOutboundMessage): void {
        const postResult = this.view?.webview.postMessage(message);
        if (postResult) {
            void postResult.then(undefined, () => undefined);
        }
    }

    private releaseView(): void {
        const disposables = this.viewDisposables;
        this.viewDisposables = [];
        this.view = undefined;
        this.viewReady = false;

        for (const disposable of disposables) {
            disposable.dispose();
        }
    }
}

function normalizeState(state: CapabilitySearchViewState): CapabilitySearchViewState {
    const matchCount =
        typeof state.matchCount === 'number' && Number.isFinite(state.matchCount)
            ? Math.max(0, Math.floor(state.matchCount))
            : undefined;

    return {
        query: typeof state.query === 'string' ? state.query : '',
        matchCount,
        status: typeof state.status === 'string' ? state.status : undefined,
        busy: state.busy === true,
    };
}

function statesEqual(left: CapabilitySearchViewState, right: CapabilitySearchViewState): boolean {
    return (
        left.query === right.query &&
        left.matchCount === right.matchCount &&
        left.status === right.status &&
        left.busy === right.busy
    );
}

function parseInboundMessage(value: unknown): CapabilitySearchInboundMessage | undefined {
    if (!isRecord(value) || typeof value.type !== 'string') {
        return undefined;
    }

    switch (value.type) {
        case 'ready':
        case 'clear':
        case 'close':
        case 'focusFirstResult':
            return { type: value.type };
        case 'queryChanged':
            return typeof value.query === 'string'
                ? { type: 'queryChanged', query: value.query }
                : undefined;
        default:
            return undefined;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createNonce(): string {
    return randomBytes(24).toString('base64');
}

function renderCapabilitySearchHtml(nonce: string): string {
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta
        http-equiv="Content-Security-Policy"
        content="default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; img-src 'none'; font-src 'none'; connect-src 'none'; media-src 'none'; worker-src 'none'; style-src 'nonce-${nonce}'; style-src-attr 'none'; script-src 'nonce-${nonce}'; script-src-attr 'none';"
    />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style nonce="${nonce}">
        :root {
            color-scheme: light dark;
        }

        * {
            box-sizing: border-box;
        }

        body {
            margin: 0;
            padding: 6px 10px 5px;
            overflow: hidden;
            color: var(--vscode-foreground);
            background: transparent;
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            font-weight: var(--vscode-font-weight);
        }

        .search-row {
            display: flex;
            align-items: center;
            gap: 4px;
            min-width: 0;
        }

        .input-wrap {
            position: relative;
            flex: 1 1 auto;
            min-width: 0;
        }

        input {
            width: 100%;
            height: 24px;
            padding: 2px 25px 2px 6px;
            border: 1px solid var(--vscode-input-border, transparent);
            border-radius: 2px;
            outline: none;
            color: var(--vscode-input-foreground);
            background: var(--vscode-input-background);
            font: inherit;
        }

        input::placeholder {
            color: var(--vscode-input-placeholderForeground);
        }

        input:focus {
            border-color: var(--vscode-focusBorder);
        }

        input::-webkit-search-cancel-button {
            display: none;
        }

        button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 24px;
            height: 24px;
            padding: 0;
            border: 1px solid transparent;
            border-radius: 3px;
            outline: none;
            color: var(--vscode-icon-foreground, var(--vscode-foreground));
            background: transparent;
            font: inherit;
            line-height: 1;
            cursor: pointer;
        }

        button:hover {
            background: var(--vscode-toolbar-hoverBackground);
        }

        button:focus-visible {
            border-color: var(--vscode-focusBorder);
        }

        .clear-button {
            position: absolute;
            top: 0;
            right: 0;
        }

        .clear-button[hidden] {
            display: none;
        }

        .button-glyph {
            font-size: 17px;
            transform: translateY(-1px);
        }

        .status {
            height: 17px;
            padding: 2px 1px 0;
            overflow: hidden;
            color: var(--vscode-descriptionForeground);
            font-size: 0.92em;
            line-height: 15px;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .visually-hidden {
            position: absolute;
            width: 1px;
            height: 1px;
            padding: 0;
            margin: -1px;
            overflow: hidden;
            clip: rect(0, 0, 0, 0);
            white-space: nowrap;
            border: 0;
        }
    </style>
</head>
<body>
    <label class="visually-hidden" for="capability-search-input">Filter capabilities</label>
    <div class="search-row">
        <div class="input-wrap">
            <input
                id="capability-search-input"
                type="search"
                placeholder="Filter capabilities…"
                aria-describedby="capability-search-status"
                autocomplete="off"
                autocapitalize="none"
                spellcheck="false"
            />
            <button
                id="clear-button"
                class="clear-button"
                type="button"
                title="Clear search"
                aria-label="Clear capability search"
                hidden
            ><span class="button-glyph" aria-hidden="true">×</span></button>
        </div>
        <button
            id="close-button"
            type="button"
            title="Close search"
            aria-label="Close capability search"
        ><span class="button-glyph" aria-hidden="true">×</span></button>
    </div>
    <div
        id="capability-search-status"
        class="status"
        role="status"
        aria-live="polite"
        aria-atomic="true"
    >Type to filter capabilities</div>

    <script nonce="${nonce}">
        (() => {
            'use strict';

            const vscode = acquireVsCodeApi();
            const input = document.getElementById('capability-search-input');
            const clearButton = document.getElementById('clear-button');
            const closeButton = document.getElementById('close-button');
            const status = document.getElementById('capability-search-status');

            const post = (message) => vscode.postMessage(message);

            const updateClearButton = () => {
                clearButton.hidden = input.value.length === 0;
            };

            const defaultStatus = (state) => {
                if (state.busy) {
                    return 'Filtering capabilities…';
                }
                if (typeof state.matchCount === 'number') {
                    if (state.matchCount === 0) {
                        return 'No capabilities match this search';
                    }
                    return state.matchCount === 1 ? '1 match' : state.matchCount + ' matches';
                }
                return state.query ? 'Filtering capabilities…' : 'Type to filter capabilities';
            };

            const applyState = (state) => {
                if (!state || typeof state !== 'object') {
                    return;
                }

                const query = typeof state.query === 'string' ? state.query : '';
                if (input.value !== query) {
                    input.value = query;
                }
                updateClearButton();

                const statusText = typeof state.status === 'string' && state.status.length > 0
                    ? state.status
                    : defaultStatus(state);
                status.textContent = statusText;
                document.body.setAttribute('aria-busy', state.busy === true ? 'true' : 'false');
            };

            input.addEventListener('input', () => {
                updateClearButton();
                post({ type: 'queryChanged', query: input.value });
            });

            input.addEventListener('keydown', (event) => {
                if (event.isComposing) {
                    return;
                }
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    post({ type: 'close' });
                    return;
                }
                if (event.key === 'ArrowDown' || event.key === 'Enter') {
                    event.preventDefault();
                    post({ type: 'focusFirstResult' });
                }
            });

            clearButton.addEventListener('click', () => {
                input.value = '';
                updateClearButton();
                input.focus();
                post({ type: 'clear' });
            });

            closeButton.addEventListener('click', () => {
                post({ type: 'close' });
            });

            window.addEventListener('message', (event) => {
                const message = event.data;
                if (!message || typeof message !== 'object') {
                    return;
                }
                if (message.type === 'state') {
                    applyState(message.state);
                    return;
                }
                if (message.type === 'focus') {
                    requestAnimationFrame(() => {
                        input.focus();
                        if (message.select === true) {
                            input.select();
                        }
                    });
                }
            });

            post({ type: 'ready' });
        })();
    </script>
</body>
</html>`;
}
