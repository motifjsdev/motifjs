import { Application, Component, Frame } from '@motifx/core';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const setVisibility = (value: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
};

const realFrame = window.requestAnimationFrame;
const holdFrames = () => {
    const queue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => { queue.push(cb); return queue.length; }) as any;
    return () => {
        window.requestAnimationFrame = realFrame;
        queue.splice(0).forEach((cb) => realFrame(cb));
    };
};

function hiddenTabAnimation() {
    const target: any = new EventTarget();
    let resolve!: () => void;
    let reject!: (e: any) => void;
    target.finished = new Promise<void>((r, j) => { resolve = r; reject = j; });
    target.finished.catch(() => { });
    target.playState = 'running';
    target.finishCalls = 0;
    target.finish = () => { target.finishCalls++; target.playState = 'finished'; resolve(); };
    target.cancel = () => { target.playState = 'idle'; reject(new Error('AbortError')); };
    return target;
}

function stubAnimate(c: Component) {
    const made: any[] = [];
    (c.element as any).animate = () => {
        const animation = hiddenTabAnimation();
        made.push(animation);
        return animation;
    };
    return made;
}

const fade = (c: Component, duration: number) => { c.motif.options.transition.classes = { name: 'fx', duration } as any; };

function mount() {
    const root = new Component('div');
    root.build();
    document.body.appendChild(root.element as any);
    const frame = new Frame();
    root.controls.add(frame);
    return { root, frame };
}

const inDom = (c: Component) => !!c.element && document.body.contains(c.element as any);

describe('a transition in a hidden document does not hold the content back', () => {
    let release: (() => void) | null = null;

    afterEach(() => {
        if (release) release();
        release = null;
        setVisibility('visible');
        document.body.innerHTML = '';
    });

    test('while the document is visible, a CSS leave still waits for its frame', async () => {
        const { frame } = mount();
        const a = new Component('p');
        fade(a, 300);
        await frame.navigate(a);
        release = holdFrames();
        void frame.navigate(new Component('span'));
        await tick(20);
        expect(inDom(a)).toBe(true);
        expect(a.isDisposed).toBe(false);
        expect((a.element as HTMLElement).classList.contains('fx-leave-active')).toBe(true);
    });

    test('a CSS leave that starts while the document is hidden ends at once', async () => {
        const { frame } = mount();
        const a = new Component('p');
        fade(a, 300);
        await frame.navigate(a);
        release = holdFrames();
        setVisibility('hidden');
        void frame.navigate(new Component('span'));
        await tick(20);
        expect(a.isDisposed).toBe(true);
        expect(inDom(a)).toBe(false);
    });

    test('a CSS leave that is running when the document becomes hidden ends then', async () => {
        const { frame } = mount();
        const a = new Component('p');
        fade(a, 5000);
        await frame.navigate(a);
        void frame.navigate(new Component('span'));
        await tick(60);
        expect(inDom(a)).toBe(true);
        expect((a.element as HTMLElement).classList.contains('fx-leave-to')).toBe(true);
        setVisibility('hidden');
        await tick(20);
        expect(a.isDisposed).toBe(true);
        expect(inDom(a)).toBe(false);
    });

    test('a keyframe leave that starts while the document is hidden ends at once, without its finish event', async () => {
        const { frame } = mount();
        const a = new Component('p');
        await frame.navigate(a);
        a.motif.options.transition.out({ keyframes: [{ opacity: 1 }, { opacity: 0 }], options: 300 });
        const made = stubAnimate(a);
        setVisibility('hidden');
        void frame.navigate(new Component('span'));
        await tick(20);
        expect(made).toHaveLength(1);
        expect(made[0].finishCalls).toBe(1);
        expect(a.isDisposed).toBe(true);
        expect(inDom(a)).toBe(false);
    });

    test('a keyframe leave that is running when the document becomes hidden ends then', async () => {
        const { frame } = mount();
        const a = new Component('p');
        await frame.navigate(a);
        a.motif.options.transition.out({ keyframes: [{ opacity: 1 }, { opacity: 0 }], options: 300 });
        const made = stubAnimate(a);
        void frame.navigate(new Component('span'));
        await tick(20);
        expect(inDom(a)).toBe(true);
        setVisibility('hidden');
        await tick(20);
        expect(made[0].finishCalls).toBe(1);
        expect(a.isDisposed).toBe(true);
    });

    test('transition.run calls back once, also when the finish event arrives after the document is shown again', async () => {
        const { root } = mount();
        const c = new Component('p');
        root.controls.add(c);
        const made = stubAnimate(c);
        let calls = 0;
        c.motif.options.transition.run([{ opacity: 1 }, { opacity: 0 }], 300, () => { calls++; });
        await tick(10);
        expect(calls).toBe(0);
        setVisibility('hidden');
        await tick(10);
        expect(calls).toBe(1);
        setVisibility('visible');
        made[0].dispatchEvent(new Event('finish'));
        await tick(10);
        expect(calls).toBe(1);
    });

    test('a leave that ended in a hidden document leaves the next enter free to play', async () => {
        const { root } = mount();
        const c = new Component('p');
        fade(c, 300);
        root.controls.add(c);
        await tick(40);
        setVisibility('hidden');
        await c.motif.hide();
        await tick(10);
        setVisibility('visible');
        void c.motif.show();
        await tick(40);
        expect(inDom(c)).toBe(true);
        expect((c.element as HTMLElement).classList.contains('fx-enter-active')).toBe(true);
    });
});

describe('the router leaves a page with a leave transition while the tab is hidden', () => {
    let app: Application | null = null;
    let release: (() => void) | null = null;

    afterEach(() => {
        if (release) release();
        release = null;
        setVisibility('visible');
        try { app?.dispose(); } catch { }
        app = null;
        document.body.innerHTML = '';
    });

    test('the old layout is disposed without waiting for animation frames', async () => {
        const disposed: string[] = [];
        class Layout extends Component {
            constructor() { super('section'); }
            onConfigured() { fade(this, 300); }
            onBuilt() { this.motif.setDisposable(() => { disposed.push('layout'); }); }
        }
        class Login extends Component {
            constructor() { super('main'); }
        }
        window.history.replaceState(null, '', '/');
        const host = document.createElement('div');
        document.body.appendChild(host);
        app = Application.CreateBuilder().build();
        app.useRouter({ routes: [{ path: '/', control: () => new Layout() }, { path: '/login', control: () => new Login() }], mode: 'history' });
        app.run(host);
        await tick(30);
        expect(host.querySelector('section')).not.toBeNull();

        release = holdFrames();
        setVisibility('hidden');
        const settled = await Promise.race([
            app.router.navigate('/login').then(() => 'settled'),
            tick(1500).then(() => 'still waiting'),
        ]);
        await tick(20);
        expect(settled).toBe('settled');
        expect(window.location.pathname).toBe('/login');
        expect(disposed).toEqual(['layout']);
        expect(host.querySelector('section')).toBeNull();
        expect(host.querySelector('main')).not.toBeNull();
    });
});
