import { Component, motifComponent, reactive } from '/dist/index.esm.js';

const params = new URLSearchParams(location.search);
const browser = params.get('browser') || 'unknown';
const pageName = params.get('page') || 'number-input';
const results = {};
const out = document.getElementById('out');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function record(name, ok, detail) { results[name] = { ok: !!ok, detail: detail == null ? '' : String(detail) }; out.textContent = JSON.stringify(results, null, 1); }

const state = reactive({ n: 5 });
const store = (e) => { state.n = e.target.value === "" ? null : Number(e.target.value); };
const kinds = {
    model: () => motifComponent('input', (i) => { i.attr.add({ type: 'number', step: 'any' }); i.bindings.model(state, 'n'); }),
    value: () => motifComponent('input', (i) => { i.attr.add({ type: 'number', step: 'any' }); i.bindings.add('value', () => state.n); i.motif.on('input', store); }),
    attr: () => motifComponent('input', (i) => { i.attr.add({ type: 'number', step: 'any', value: () => state.n }); i.motif.on('input', store); }),
};

async function type(el, text) {
    state.n = 5;
    await sleep(5);
    el.focus();
    el.select();
    for (const key of text) {
        document.execCommand('insertText', false, key);
        await sleep(5);
    }
}

async function main() {
    const root = new Component(document.getElementById('app'));
    root.build();
    const plain = document.body.appendChild(document.createElement('input'));
    plain.type = 'number';
    plain.step = 'any';
    const other = document.body.appendChild(document.createElement('button'));

    for (const [kind, create] of Object.entries(kinds)) {
        const input = create();
        root.controls.add(input);
        const el = input.element;
        for (const text of ['-3', '2.5', '-0.5', '1.05', '10.50', '1e3', '1e30', '12', '007']) {
            plain.value = 5;
            await type(plain, text);
            const native = plain.value;
            await type(el, text);
            record(`${kind}: ${text}`, el.value === native && state.n === Number(native), `box=${el.value} native=${native} model=${state.n}`);
        }

        await type(el, '-');
        record(`${kind}: an unfinished number is null in the model and stays in the box`, state.n === null && el.validity.badInput, `model=${state.n} badInput=${el.validity.badInput}`);
        state.n = 8;
        await sleep(5);
        record(`${kind}: a value from code replaces the unfinished number`, el.value === '8', el.value);

        await type(el, '7');
        el.select();
        document.execCommand('delete');
        await sleep(5);
        record(`${kind}: an emptied box is null`, state.n === null && el.value === '' && !el.validity.badInput, `model=${state.n}`);

        if (kind !== 'attr') {
            await type(el, '7');
            state.n = null;
            await sleep(5);
            record(`${kind}: null from code empties the box`, el.value === '', el.value);
        }
        input.dispose();
    }

    const loose = motifComponent('input', (i) => { i.attr.add({ type: 'number' }); i.bindings.add('value', () => state.n); });
    root.controls.add(loose);
    await type(loose.element, '-');
    other.focus();
    state.n = null;
    await sleep(5);
    record('value without a handler: a clear button empties an unfinished number', !loose.element.validity.badInput, `badInput=${loose.element.validity.badInput}`);

    state.n = 5;
    await sleep(5);
    const modelled = kinds.model();
    root.controls.add(modelled);
    await type(modelled.element, '1.0');
    state.n = 2;
    await sleep(5);
    record('model: another number from code replaces the typed one', modelled.element.value === '2', modelled.element.value);
}

main().catch(e => record('page', false, e && e.stack)).then(() => fetch(`/report?page=${pageName}&browser=${browser}`, { method: 'POST', body: JSON.stringify({ ua: navigator.userAgent, results }) }));
