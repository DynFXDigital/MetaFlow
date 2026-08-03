import * as assert from 'assert';

class MockDisposable {
    disposed = false;

    constructor(private readonly onDispose: () => void = () => undefined) {}

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.onDispose();
    }
}

class MockWebview {
    html = '';
    options: { enableScripts?: boolean; localResourceRoots?: readonly unknown[] } = {};
    readonly postedMessages: unknown[] = [];
    readonly postResults: boolean[] = [];
    private readonly messageListeners = new Set<(message: unknown) => void>();

    onDidReceiveMessage(listener: (message: unknown) => void): MockDisposable {
        this.messageListeners.add(listener);
        return new MockDisposable(() => this.messageListeners.delete(listener));
    }

    postMessage(message: unknown): Thenable<boolean> {
        this.postedMessages.push(message);
        return Promise.resolve(this.postResults.shift() ?? true);
    }

    receive(message: unknown): void {
        for (const listener of [...this.messageListeners]) {
            listener(message);
        }
    }
}

class MockWebviewView {
    readonly webview = new MockWebview();
    readonly showCalls: boolean[] = [];
    visible = true;
    private readonly disposeListeners = new Set<() => void>();
    private readonly visibilityListeners = new Set<() => void>();

    onDidChangeVisibility(listener: () => void): MockDisposable {
        this.visibilityListeners.add(listener);
        return new MockDisposable(() => this.visibilityListeners.delete(listener));
    }

    onDidDispose(listener: () => void): MockDisposable {
        this.disposeListeners.add(listener);
        return new MockDisposable(() => this.disposeListeners.delete(listener));
    }

    show(preserveFocus?: boolean): void {
        this.showCalls.push(preserveFocus ?? false);
    }

    setVisible(visible: boolean): void {
        this.visible = visible;
        for (const listener of [...this.visibilityListeners]) {
            listener();
        }
    }

    disposeView(): void {
        for (const listener of [...this.disposeListeners]) {
            listener();
        }
    }
}

type CapabilitySearchViewModule = typeof import('../../views/capabilitySearchView');

function loadCapabilitySearchView(): CapabilitySearchViewModule {
    const moduleInternals = require('module') as {
        _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown;
    };
    const originalLoad = moduleInternals._load;
    moduleInternals._load = function patchedLoad(
        request: string,
        parent: NodeModule | null,
        isMain: boolean,
    ): unknown {
        if (request === 'vscode') {
            return {};
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    const targetPath = require.resolve('../../views/capabilitySearchView');
    delete require.cache[targetPath];

    try {
        return require(targetPath) as CapabilitySearchViewModule;
    } finally {
        moduleInternals._load = originalLoad;
    }
}

function resolveProvider(
    provider: InstanceType<CapabilitySearchViewModule['CapabilitySearchViewProvider']>,
    view: MockWebviewView,
): void {
    provider.resolveWebviewView(view as never);
}

suite('CapabilitySearchViewProvider', () => {
    test('formats empty and very broad result guidance', () => {
        const { formatCapabilitySearchStatus } = loadCapabilitySearchView();

        assert.strictEqual(
            formatCapabilitySearchStatus(0),
            'No capabilities match this search',
        );
        assert.strictEqual(formatCapabilitySearchStatus(200), undefined);
        assert.strictEqual(
            formatCapabilitySearchStatus(201),
            '201 matches — expand a repository or refine your search',
        );
    });

    test('renders strict accessible HTML and rehydrates host-owned state on ready', () => {
        const {
            CAPABILITY_SEARCH_VIEW_TYPE,
            CapabilitySearchViewProvider,
        } = loadCapabilitySearchView();
        let readyCalls = 0;
        const provider = new CapabilitySearchViewProvider({
            onDidChangeQuery: () => undefined,
            onDidClear: () => undefined,
            onDidClose: () => undefined,
            onDidFocusFirstResult: () => undefined,
            onDidReady: () => {
                readyCalls += 1;
            },
        });
        const unsafeQuery = '<img src=x onerror=alert(1)>';
        const unsafeStatus = '<b>1 match</b>';
        provider.updateState({
            query: unsafeQuery,
            matchCount: 1.9,
            status: unsafeStatus,
            busy: true,
        });

        const view = new MockWebviewView();
        resolveProvider(provider, view);

        assert.strictEqual(CapabilitySearchViewProvider.viewType, CAPABILITY_SEARCH_VIEW_TYPE);
        assert.strictEqual(CAPABILITY_SEARCH_VIEW_TYPE, 'metaflow-capability-search');
        assert.deepStrictEqual(view.webview.options, {
            enableScripts: true,
            localResourceRoots: [],
        });
        assert.ok(view.webview.html.includes('Content-Security-Policy'));
        assert.ok(view.webview.html.includes('default-src \'none\''));
        assert.ok(!view.webview.html.includes("'unsafe-inline'"));
        assert.ok(!view.webview.html.includes("'unsafe-eval'"));
        assert.ok(view.webview.html.includes('for="capability-search-input"'));
        assert.ok(view.webview.html.includes('role="status"'));
        assert.ok(view.webview.html.includes('aria-live="polite"'));
        assert.ok(view.webview.html.includes('aria-label="Clear capability search"'));
        assert.ok(view.webview.html.includes('aria-label="Close capability search"'));
        assert.ok(
            view.webview.html.includes("event.key === 'ArrowDown' || event.key === 'Enter'"),
            'Arrow Down and Enter should route keyboard focus to the first result',
        );
        assert.ok(view.webview.html.includes("post({ type: 'focusFirstResult' })"));
        assert.ok(view.webview.html.includes("event.key === 'Escape'"));
        assert.ok(!view.webview.html.includes(unsafeQuery));
        assert.ok(!view.webview.html.includes(unsafeStatus));

        const styleNonce = view.webview.html.match(/<style nonce="([^"]+)"/)?.[1];
        const scriptNonce = view.webview.html.match(/<script nonce="([^"]+)"/)?.[1];
        assert.ok(styleNonce);
        assert.strictEqual(scriptNonce, styleNonce);
        assert.ok(view.webview.html.includes(`style-src 'nonce-${styleNonce}'`));
        assert.ok(view.webview.html.includes(`script-src 'nonce-${styleNonce}'`));

        assert.strictEqual(view.webview.postedMessages.length, 0);
        view.webview.receive({ type: 'ready' });

        assert.deepStrictEqual(view.webview.postedMessages, [
            {
                type: 'state',
                state: {
                    query: unsafeQuery,
                    matchCount: 1,
                    status: unsafeStatus,
                    busy: true,
                },
            },
        ]);
        assert.strictEqual(readyCalls, 1);

        view.webview.receive({ type: 'ready' });
        assert.strictEqual(view.webview.postedMessages.length, 2);
        assert.strictEqual(readyCalls, 1);

        provider.dispose();
    });

    test('validates messages and reports the complete interaction contract', () => {
        const { CapabilitySearchViewProvider } = loadCapabilitySearchView();
        const queries: string[] = [];
        let clearCalls = 0;
        let closeCalls = 0;
        let focusFirstCalls = 0;
        const provider = new CapabilitySearchViewProvider({
            onDidChangeQuery: (query) => queries.push(query),
            onDidClear: () => {
                clearCalls += 1;
            },
            onDidClose: () => {
                closeCalls += 1;
            },
            onDidFocusFirstResult: () => {
                focusFirstCalls += 1;
            },
        });
        const view = new MockWebviewView();
        resolveProvider(provider, view);

        view.webview.receive(undefined);
        view.webview.receive({ type: 'queryChanged', query: 42 });
        view.webview.receive({ type: 'unknown' });
        view.webview.receive({ type: 'queryChanged', query: 'dev tool' });
        view.webview.receive({ type: 'clear' });
        view.webview.receive({ type: 'close' });
        view.webview.receive({ type: 'focusFirstResult' });

        assert.deepStrictEqual(queries, ['dev tool']);
        assert.strictEqual(clearCalls, 1);
        assert.strictEqual(closeCalls, 1);
        assert.strictEqual(focusFirstCalls, 1);

        provider.dispose();
    });

    test('queues focus before resolution, retries failed delivery, and avoids redundant state messages', async () => {
        const { CapabilitySearchViewProvider } = loadCapabilitySearchView();
        const provider = new CapabilitySearchViewProvider({
            onDidChangeQuery: () => undefined,
            onDidClear: () => undefined,
            onDidClose: () => undefined,
            onDidFocusFirstResult: () => undefined,
        });

        provider.focus({ select: false });
        const view = new MockWebviewView();
        view.webview.postResults.push(true, false);
        resolveProvider(provider, view);
        view.webview.receive({ type: 'ready' });

        assert.deepStrictEqual(view.webview.postedMessages, [
            {
                type: 'state',
                state: {
                    query: '',
                    matchCount: undefined,
                    status: undefined,
                    busy: false,
                },
            },
            { type: 'focus', select: false },
        ]);

        await Promise.resolve();
        view.webview.receive({ type: 'ready' });
        assert.deepStrictEqual(view.webview.postedMessages.slice(-2), [
            {
                type: 'state',
                state: {
                    query: '',
                    matchCount: undefined,
                    status: undefined,
                    busy: false,
                },
            },
            { type: 'focus', select: false },
        ]);
        await Promise.resolve();

        provider.updateState({ query: 'developer' });
        assert.strictEqual(view.webview.postedMessages.length, 5);
        provider.updateState({ query: 'developer' });
        assert.strictEqual(view.webview.postedMessages.length, 5);

        provider.setResults({ matchCount: -4, status: 'No matches', busy: false });
        assert.deepStrictEqual(provider.getState(), {
            query: 'developer',
            matchCount: 0,
            status: 'No matches',
            busy: false,
        });

        provider.focus();
        assert.deepStrictEqual(view.showCalls, [false]);
        assert.deepStrictEqual(view.webview.postedMessages.at(-1), {
            type: 'focus',
            select: true,
        });

        provider.dispose();
    });

    test('detaches disposed views and rehydrates a replacement view', () => {
        const { CapabilitySearchViewProvider } = loadCapabilitySearchView();
        const queries: string[] = [];
        let disposeCalls = 0;
        const provider = new CapabilitySearchViewProvider({
            onDidChangeQuery: (query) => queries.push(query),
            onDidClear: () => undefined,
            onDidClose: () => undefined,
            onDidFocusFirstResult: () => undefined,
            onDidDispose: () => {
                disposeCalls += 1;
            },
        });
        const firstView = new MockWebviewView();
        resolveProvider(provider, firstView);
        firstView.webview.receive({ type: 'ready' });
        firstView.disposeView();
        assert.strictEqual(disposeCalls, 1);

        provider.setQuery('security');
        firstView.webview.receive({ type: 'queryChanged', query: 'ignored' });
        assert.deepStrictEqual(queries, []);
        assert.strictEqual(firstView.webview.postedMessages.length, 1);

        const secondView = new MockWebviewView();
        resolveProvider(provider, secondView);
        secondView.webview.receive({ type: 'ready' });
        assert.deepStrictEqual(secondView.webview.postedMessages, [
            {
                type: 'state',
                state: {
                    query: 'security',
                    matchCount: undefined,
                    status: undefined,
                    busy: false,
                },
            },
        ]);

        provider.dispose();
        secondView.webview.receive({ type: 'queryChanged', query: 'ignored too' });
        assert.deepStrictEqual(queries, []);
    });
});
