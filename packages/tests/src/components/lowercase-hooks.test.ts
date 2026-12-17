/**
 * @jest-environment jsdom
 */
import { Component, errorHandler, motifComponent } from '@motifx/core';

let warn: jest.SpyInstance;
let unbind: () => void;
let reported: any[];

beforeEach(() => {
    errorHandler.setDevelopmentMode(true);
    reported = [];
    unbind = errorHandler.addListener(e => reported.push(e));
    warn = jest.spyOn(console, 'warn').mockImplementation(() => { });
});

afterEach(() => {
    unbind();
    warn.mockRestore();
    errorHandler.setDevelopmentMode(false);
    document.body.innerHTML = '';
});

const warnings = () => warn.mock.calls.map(c => String(c[0])).filter(l => l.includes('MJX132'));

function mount(make: () => Component) {
    const host = new Component(document.body.appendChild(document.createElement('div')));
    host.build();
    try { host.controls.add(make()); } catch { }
    return host;
}

describe('MJX132 reports a lifecycle hook spelled in lower case', () => {
    test('a method named onbuilt, which MotifJS no longer calls', () => {
        class NoteCard extends Component { constructor() { super('div'); } onbuilt() { } }
        mount(() => new NoteCard());
        expect(warnings()).toEqual([expect.stringContaining('NoteCard defines onbuilt')]);
        expect(warnings()[0]).toContain('Rename it to onBuilt');
    });

    test('every lower-case spelling of the 1.1.0 hooks', () => {
        class OldPage extends Component {
            constructor() { super('div'); }
            onmounted() { }
            ondisposing() { }
            ondisposed() { }
            oninitialized() { }
            onvisibilitychanged() { }
        }
        mount(() => new OldPage());
        const w = warnings();
        expect(w).toHaveLength(5);
        for (const [member, hook] of [['onmounted', 'onMounted'], ['ondisposing', 'onDisposing'], ['ondisposed', 'onDisposed'], ['oninitialized', 'onInitialized'], ['onvisibilitychanged', 'onVisibilityChanged']]) {
            expect(w).toContainEqual(expect.stringContaining(`OldPage defines ${member}`));
            expect(w).toContainEqual(expect.stringContaining(`Rename it to ${hook}`));
        }
    });

    test('an arrow function field', () => {
        class Toolbar extends Component { constructor() { super('div'); } onbuilt = () => { }; }
        mount(() => new Toolbar());
        expect(warnings()).toEqual([expect.stringContaining('Toolbar defines onbuilt')]);
    });

    test('a hook inherited from a base class', () => {
        class BaseList extends Component { constructor() { super('ul'); } onmounted() { } }
        class TaskList extends BaseList { }
        mount(() => new TaskList());
        expect(warnings()).toEqual([expect.stringContaining('TaskList defines onmounted')]);
    });

    test('reported once per class', () => {
        class Panel extends Component { constructor() { super('div'); } onbuilt() { } }
        mount(() => new Panel());
        mount(() => new Panel());
        expect(warnings()).toHaveLength(1);
    });
});

describe('MJX132 stays silent', () => {
    test('camelCase hooks and the oninitializeComponent hook', () => {
        class Good extends Component {
            constructor() { super('div'); }
            initializeComponent() { }
            oninitializeComponent() { }
            onBuilt() { }
            onMounted() { }
            onDisposing() { }
            onVisibilityChanged() { }
        }
        mount(() => new Good());
        expect(warnings()).toEqual([]);
    });

    test('a lower-case hook given as an option, which still runs', () => {
        const ran: string[] = [];
        mount(() => motifComponent('div', { onbuilt: () => ran.push('onbuilt') }) as Component);
        expect(ran).toEqual(['onbuilt']);
        expect(warnings()).toEqual([]);
    });

    test('a lower-case hook given as a prop to a class component, which still runs', () => {
        const ran: string[] = [];
        class Card extends Component { constructor(props?: any) { super('div', props); } }
        mount(() => motifComponent(Card, { onbuilt: () => ran.push('onbuilt') }) as Component);
        mount(() => new Card({ onbuilding: () => ran.push('onbuilding') }));
        expect(ran).toEqual(['onbuilt', 'onbuilding']);
        expect(warnings()).toEqual([]);
    });

    test('members that only start like a hook', () => {
        class Form extends Component { constructor() { super('form'); } onbuiltin() { } onsave() { } onmountedCount = 0; }
        mount(() => new Form());
        expect(warnings()).toEqual([]);
    });

    test('outside development mode', () => {
        errorHandler.setDevelopmentMode(false);
        class Quiet extends Component { constructor() { super('div'); } onbuilt() { } }
        mount(() => new Quiet());
        expect(warnings()).toEqual([]);
    });

    test('the component behaves as before; the warning only reports', () => {
        const ran: string[] = [];
        class Old extends Component { constructor() { super('div'); } onbuilt() { ran.push('onbuilt'); } }
        mount(() => new Old());
        expect(ran).toEqual([]);
        expect(reported).toEqual([]);
    });
});
