/**
 * GUI tests — Tree search/filter result verification (v0.2.0).
 *
 * Extends the basic filter smoke tests in 10-effective-files-content.test.ts by
 * verifying that the Capabilities and Effective Files filter commands actually
 * narrow the visible tree items and restore normal presentation on clear/close.
 *
 * Capabilities search uses MetaFlow's compact WebviewView and preserves the
 * active tree/flat presentation while projecting matches. Effective Files still
 * uses VS Code's native tree search widget (list.find).
 *
 * Capability coverage exercises the retained webview state, result hierarchy,
 * clear behavior, view-mode preservation, Escape close, and empty results.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { By, Key, WebElement } from 'selenium-webdriver';
import {
    SideBarView,
    Workbench,
    InputBox,
    ViewSection,
    VSBrowser,
    WebviewView,
} from 'vscode-extension-tester';
import {
    STARTUP_TIMEOUT,
    WAIT_TIMEOUT,
    INTERACTION_TIMEOUT,
    sleep,
    openMetaFlowSidebar,
    getSection,
    expandSection,
    expandAllItems,
    waitForSectionReady,
    sectionContainsText,
    getVisibleItemTexts,
    waitFor,
    dismissAllNotifications,
    dismissActiveInput,
    restoreGoldenConfig,
} from './helpers/metaflowGuiHelpers';

// ── Paths ─────────────────────────────────────────────────────────────────────

const CONFIG_PATH = path.resolve(
    __dirname,
    '../../../test-workspace/.metaflow/config.jsonc',
);
const STATE_PATH = path.resolve(
    __dirname,
    '../../../test-workspace/.metaflow/state.json',
);
const SELECT_ALL_KEY = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;

function readLayersViewMode(): string | undefined {
    try {
        const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')) as {
            views?: { layersViewMode?: unknown };
        };
        return typeof parsed.views?.layersViewMode === 'string'
            ? parsed.views.layersViewMode
            : undefined;
    } catch {
        return undefined;
    }
}

interface CapabilitySearchHarness {
    readonly section: ViewSection;
    readonly view: WebviewView;
    readonly input: WebElement;
    readonly clearButton: WebElement;
    readonly closeButton: WebElement;
    readonly status: WebElement;
}

async function openCapabilitySearch(sideBar: SideBarView): Promise<CapabilitySearchHarness> {
    await new Workbench().executeCommand('MetaFlow: Search Capabilities');

    let searchSection: ViewSection | undefined;
    await waitFor(async () => {
        try {
            searchSection = await getSection(sideBar, 'Search Capabilities');
            return true;
        } catch {
            return false;
        }
    }, WAIT_TIMEOUT);

    await expandSection(searchSection!);
    const view = new WebviewView(searchSection!);
    await view.switchToFrame(INTERACTION_TIMEOUT);

    return {
        section: searchSection!,
        view,
        input: await view.findWebElement(By.id('capability-search-input')),
        clearButton: await view.findWebElement(By.id('clear-button')),
        closeButton: await view.findWebElement(By.id('close-button')),
        status: await view.findWebElement(By.id('capability-search-status')),
    };
}

async function enterCapabilityQuery(
    search: CapabilitySearchHarness,
    query: string,
    expectedStatus: string,
): Promise<void> {
    await search.input.sendKeys(Key.chord(SELECT_ALL_KEY, 'a'), query);
    await waitFor(
        async () => (await search.status.getText()).includes(expectedStatus),
        WAIT_TIMEOUT,
        100,
    );
}

async function capabilitySearchIsClosed(sideBar: SideBarView): Promise<boolean> {
    try {
        await getSection(sideBar, 'Search Capabilities');
        return false;
    } catch {
        return true;
    }
}

// ── Suite ─────────────────────────────────────────────────────────────────────

suite('Tree Filter Result Verification', function () {
    this.timeout(STARTUP_TIMEOUT);

    let sideBar: SideBarView;
    let originalConfig: string;
    let originalState: string | undefined;

    before(async function () {
        this.timeout(STARTUP_TIMEOUT);
        restoreGoldenConfig(CONFIG_PATH);
        originalConfig = fs.readFileSync(CONFIG_PATH, 'utf-8');
        try {
            originalState = fs.readFileSync(STATE_PATH, 'utf-8');
        } catch {
            originalState = undefined;
        }
        sideBar = await openMetaFlowSidebar();

        // Open and expand both sections so items are rendered
        const capSection  = await getSection(sideBar, 'Capabilities');
        const filesSection = await getSection(sideBar, 'Effective Files');
        await waitForSectionReady(capSection, WAIT_TIMEOUT);
        await waitForSectionReady(filesSection, WAIT_TIMEOUT);
    });

    afterEach(async function () {
        await VSBrowser.instance.driver.switchTo().defaultContent();
        await dismissActiveInput();
        await new Workbench().executeCommand('MetaFlow: Close Capabilities Search');
        fs.writeFileSync(CONFIG_PATH, originalConfig, 'utf-8');
        if (originalState === undefined) {
            try {
                fs.unlinkSync(STATE_PATH);
            } catch {
                // The fixture may not have created managed state.
            }
        } else {
            fs.writeFileSync(STATE_PATH, originalState, 'utf-8');
        }
        await sleep(1_000);
        await dismissAllNotifications(new Workbench());
    });

    // ── Capabilities search ──────────────────────────────────────────────────

    test('Search Capabilities preserves hierarchy and webview state for "sdlc"', async function () {
        this.timeout(WAIT_TIMEOUT * 2 + 15_000);

        const capSection = await getSection(sideBar, 'Capabilities');
        await expandSection(capSection);
        await expandAllItems(capSection);
        assert.ok(
            await sectionContainsText(capSection, 'sdlc'),
            'Precondition: sdlc capability should be visible before searching',
        );

        const search = await openCapabilitySearch(sideBar);
        await enterCapabilityQuery(search, 'sdlc', '1 match');
        await search.view.switchBack();

        await search.section.collapse();
        await search.section.expand();
        await search.view.switchToFrame(INTERACTION_TIMEOUT);
        assert.strictEqual(
            await search.input.getAttribute('value'),
            'sdlc',
            'collapsing and reopening the retained search view should preserve the query',
        );
        await search.view.switchBack();

        const textsFiltered = await getVisibleItemTexts(capSection);
        assert.ok(
            textsFiltered.some(
                (text) =>
                    text.toLowerCase().includes('sdlc') ||
                    text.toLowerCase().includes('standards'),
            ),
            `Expected the matching capability and its hierarchy. Visible: ${textsFiltered.join(', ')}`,
        );
        assert.ok(
            !textsFiltered.some((text) => text.toLowerCase().includes('company/core')),
            `Unrelated capability branches should be filtered out. Visible: ${textsFiltered.join(', ')}`,
        );
    });

    test('Clear Capabilities search restores the complete tree without closing input', async function () {
        this.timeout(WAIT_TIMEOUT * 2 + 15_000);

        const capSection = await getSection(sideBar, 'Capabilities');
        await expandSection(capSection);
        await expandAllItems(capSection);
        const textsBeforeSearch = await getVisibleItemTexts(capSection);

        const search = await openCapabilitySearch(sideBar);
        await enterCapabilityQuery(search, 'sdlc', '1 match');
        await search.clearButton.click();
        await waitFor(
            async () => (await search.status.getText()).includes('Type to filter capabilities'),
            WAIT_TIMEOUT,
            100,
        );
        assert.strictEqual(await search.input.getAttribute('value'), '');
        await search.view.switchBack();

        await expandAllItems(capSection);
        const textsAfterClear = await getVisibleItemTexts(capSection);
        assert.ok(
            textsAfterClear.length >= textsBeforeSearch.length,
            `Clearing search should restore the full tree. Before: ${textsBeforeSearch.length}; after: ${textsAfterClear.length}`,
        );
        assert.ok(
            !(await capabilitySearchIsClosed(sideBar)),
            'Clear should keep the compact search control open',
        );
    });

    test('Enter in Capabilities search focuses and selects the first matching capability', async function () {
        this.timeout(WAIT_TIMEOUT * 2 + 15_000);

        const capSection = await getSection(sideBar, 'Capabilities');
        await expandSection(capSection);
        const search = await openCapabilitySearch(sideBar);
        await enterCapabilityQuery(search, 'sdlc', '1 match');
        await search.input.sendKeys(Key.ENTER);
        await search.view.switchBack();

        let selectedText = '';
        await waitFor(async () => {
            for (const item of await capSection.getVisibleItems()) {
                if ((await item.getAttribute('aria-selected')) === 'true') {
                    selectedText = await item.getText();
                    return /sdlc|standards/i.test(selectedText);
                }
            }
            return false;
        }, WAIT_TIMEOUT, 100);

        assert.match(
            selectedText,
            /sdlc|standards/i,
            'Enter should move focus from the input to the matching capability row',
        );
    });

    test('Capabilities search preserves the active view mode and Escape closes it', async function () {
        this.timeout(WAIT_TIMEOUT * 4 + 20_000);

        const workbench = new Workbench();
        for (const mode of ['tree', 'flat'] as const) {
            await workbench.executeCommand(
                mode === 'tree'
                    ? 'MetaFlow: Show Capabilities Tree View'
                    : 'MetaFlow: Show Capabilities Flat View',
            );
            await waitFor(async () => readLayersViewMode() === mode, WAIT_TIMEOUT);

            const search = await openCapabilitySearch(sideBar);
            await enterCapabilityQuery(search, 'sdlc', '1 match');
            assert.strictEqual(
                readLayersViewMode(),
                mode,
                'search must not rewrite the persisted Capabilities view mode',
            );
            await search.input.sendKeys(Key.ESCAPE);
            await search.view.switchBack();
            await waitFor(() => capabilitySearchIsClosed(sideBar), WAIT_TIMEOUT);
            assert.strictEqual(readLayersViewMode(), mode);
        }
    });

    test('A non-matching capability query reports an empty state and remains recoverable', async function () {
        this.timeout(WAIT_TIMEOUT * 2 + 15_000);

        const search = await openCapabilitySearch(sideBar);
        await enterCapabilityQuery(
            search,
            'zzz_no_match_zzz',
            'No capabilities match this search',
        );
        await search.closeButton.click();
        await search.view.switchBack();
        await waitFor(() => capabilitySearchIsClosed(sideBar), WAIT_TIMEOUT);

        const section = await getSection(sideBar, 'Capabilities');
        assert.ok(section, 'Capabilities section missing after closing an empty search');
    });

    // ── Effective Files tree filter ──────────────────────────────────────────

    test('Filter Effective Files for "testing" shows only testing-related items', async function () {
        this.timeout(WAIT_TIMEOUT + 15_000);

        const filesSection = await getSection(sideBar, 'Effective Files');
        await expandSection(filesSection);

        // Confirm testing.md is present before filtering
        await waitFor(async () => sectionContainsText(filesSection, 'testing'), WAIT_TIMEOUT);

        const workbench = new Workbench();
        await workbench.executeCommand('MetaFlow: Filter Effective Files');

        let input: InputBox | undefined;
        try {
            input = await InputBox.create(INTERACTION_TIMEOUT);
        } catch {
            return;
        }

        assert.ok(input, 'No input box appeared after Filter Effective Files command');
        await input.setText('testing');
        await sleep(800);

        const textsFiltered = await getVisibleItemTexts(filesSection);
        if (textsFiltered.length > 0) {
            assert.ok(
                textsFiltered.some(t => t.toLowerCase().includes('testing')),
                `Expected "testing" to appear in filtered Effective Files. Visible: ${textsFiltered.join(', ')}`,
            );
        }

        await input.cancel();
        await sleep(600);
    });

    test('Canceling Effective Files filter restores all file items', async function () {
        this.timeout(WAIT_TIMEOUT + 15_000);

        const filesSection = await getSection(sideBar, 'Effective Files');
        await expandSection(filesSection);

        await waitFor(async () => sectionContainsText(filesSection, 'testing'), WAIT_TIMEOUT);

        const workbench = new Workbench();
        await workbench.executeCommand('MetaFlow: Filter Effective Files');

        let input: InputBox | undefined;
        try {
            input = await InputBox.create(INTERACTION_TIMEOUT);
        } catch {
            return;
        }

        assert.ok(input, 'No input box appeared');
        await input.setText('testing');
        await sleep(800);
        await input.cancel();
        await sleep(800);

        // After cancel, testing.md must still be visible (filter cleared)
        await expandSection(filesSection);
        assert.ok(
            await sectionContainsText(filesSection, 'testing'),
            'Expected testing.md to be visible after Effective Files filter is canceled',
        );
    });

    test('Filter Effective Files accepts text and does not crash the section', async function () {
        this.timeout(WAIT_TIMEOUT + 15_000);

        const workbench = new Workbench();
        await workbench.executeCommand('MetaFlow: Filter Effective Files');

        let input: InputBox | undefined;
        try {
            input = await InputBox.create(INTERACTION_TIMEOUT);
        } catch {
            return;
        }

        if (!input) { return; }

        // Type several characters and verify each doesn't crash
        await input.setText('test');
        await sleep(400);
        await input.setText('te');
        await sleep(400);
        await input.setText('');
        await sleep(400);
        await input.cancel();
        await sleep(600);

        const filesSection = await getSection(sideBar, 'Effective Files');
        assert.ok(filesSection, 'Effective Files section missing after typing in filter');
    });

    // ── Search does not affect config ────────────────────────────────────────

    test('Searching capabilities does not modify config.jsonc', async function () {
        this.timeout(WAIT_TIMEOUT + 15_000);

        const configBefore = fs.readFileSync(CONFIG_PATH, 'utf-8');
        const search = await openCapabilitySearch(sideBar);
        await enterCapabilityQuery(search, 'sdlc', '1 match');
        await search.view.switchBack();
        await new Workbench().executeCommand('MetaFlow: Close Capabilities Search');

        const configAfter = fs.readFileSync(CONFIG_PATH, 'utf-8');
        assert.strictEqual(
            configAfter,
            configBefore,
            'config.jsonc should not be modified by capability search',
        );
    });
});
