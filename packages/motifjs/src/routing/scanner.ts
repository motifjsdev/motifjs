export const enum CharacterCodes {
    slash = 0x2F,                 // /
    question = 0x3F,              // ?
    colon = 0x3A,                 // :
    openBrace = 0x7B,             // {
    closeBrace = 0x7D,            // }
    equals = 0x3D,                // =
    $ = 0x24,
    backslash = 0x5C,             // \
}




const decodeSegment = (value: string): string => {
    try { return decodeURIComponent(value); } catch { return value; }
};

const decodeRest = (value: string): string => value.split('/').map(decodeSegment).join('/');

export const encodeRest = (value: any): string => {
    const parts: any[] = Array.isArray(value) ? value : String(value).split('/');
    return parts.filter(p => p !== undefined && p !== null && p !== '').map(p => encodeURIComponent(String(p))).join('/');
};

export const readPattern = (source: string, start: number): { pattern: string; end: number } => {
    let depth = 0;
    let inClass = false;
    let pattern = '';
    for (let i = start; i < source.length; i++) {
        const ch = source[i];
        if (ch === '\\' && i + 1 < source.length) {
            pattern += ch + source[i + 1];
            i++;
            continue;
        }
        if (inClass) {
            if (ch === ']') inClass = false;
            pattern += ch;
            continue;
        }
        if (ch === '[') {
            inClass = true;
        } else if (ch === '(') {
            depth++;
            if (depth === 1) continue;
        } else if (ch === ')') {
            depth--;
            if (depth === 0) return { pattern, end: i };
        }
        pattern += ch;
    }
    return { pattern: '', end: -1 };
};

export const stripPattern = (definition: string): string => {
    const open = definition.indexOf('(');
    if (open < 0) return definition;
    const read = readPattern(definition, open);
    if (read.end < 0) return definition;
    return definition.slice(0, open) + definition.slice(read.end + 1);
};

const plainGroups = (pattern: string): string => {
    let out = '';
    let inClass = false;
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '\\' && i + 1 < pattern.length) {
            out += ch + pattern[i + 1];
            i++;
            continue;
        }
        if (inClass) {
            if (ch === ']') inClass = false;
            out += ch;
            continue;
        }
        if (ch === '[') {
            inClass = true;
        } else if (ch === '(') {
            if (pattern[i + 1] !== '?') {
                out += '(?:';
                continue;
            }
            const close = pattern.indexOf('>', i);
            if (pattern[i + 2] === '<' && pattern[i + 3] !== '=' && pattern[i + 3] !== '!' && close > 0) {
                out += '(?:';
                i = close;
                continue;
            }
        }
        out += ch;
    }
    return out;
};

const buildPatternCapture = (t: IToken): string => {
    const segment = t.pattern !== undefined ? `(?:${plainGroups(t.pattern)})` : '[^/]{1,255}';
    if (t.isRest) return `(${segment}(?:/${segment})*)`;
    return `(${segment})`;
};

const PLAIN_STATIC = /^[\w\-.~!$&'()*+,;=:@%/]*$/;
const staticForms = new Map<string, string>();
const canonicalStatic = (value: string): string => {
    if (!value || PLAIN_STATIC.test(value)) return value;
    const known = staticForms.get(value);
    if (known !== undefined) return known;
    let result = value;
    const lead = value.startsWith('/');
    const body = lead ? value.slice(1) : value;
    if (body && body !== '.' && body !== '..' && !body.includes('/') && !body.includes('?') && !body.includes('#')) {
        try { result = (lead ? '/' : '') + new URL('/' + body, 'http://motif.local').pathname.slice(1); } catch { }
    }
    staticForms.set(value, result);
    return result;
};

export interface IToken {
    type: 'static' | 'optional' | 'parameter';
    regexs: [];
    input: string;
    default: string | undefined;
    parameterName: string;
    isOptinal: boolean;
    parameterIndex: number;
    sectionIndex: number;
    hasLeadingSlash?: boolean;
    leadingSlashTokenIndex?: number;
    hasLeadingStatic?: boolean;
    leadingStaticTokenIndex?: number;
    consumed?: boolean;
    pattern?: string;
    isRest?: boolean;
}
export class Scanner {

    constructor(public source: string) {
        this.tokens = [];
    }
    currentColumn = 0;
    tokens: IToken[] = [];
    private _groups: Array<string | null> | null = null;
    private _speller: { regex: RegExp; groups: Array<string | null> } | null = null;

    public spell(uri: string): string | null {
        if (!this._speller) {
            const groups: Array<string | null> = this._groups = [];
            try { this._speller = { regex: this.parse(), groups }; } catch { return null; } finally { this._groups = null; }
        }
        const [, path, slashes, rest] = /^([^?#]*?)(\/*)([?#][^]*)?$/.exec(uri)!;
        const found = this._speller.regex.exec(path || '/');
        if (!found) return null;
        const spelled = this._speller.groups.map((text, i) => found[i + 1] === undefined ? '' : text ?? found[i + 1]).join('');
        return spelled + (path ? slashes : slashes.slice(1)) + (rest ?? '');
    }

    addToken(token: IToken) {
        this.tokens.push(token);
    }

    public parse(): RegExp {
        if (!this.source.startsWith("/")) {
            this.source = "/" + this.source;
        }
        // Sondaki '/' karakterlerini normalize et (kök '/' hariç): '/app/' deseni '/app' ile aynı
        while (this.source.length > 1 && this.source.endsWith('/')) {
            this.source = this.source.slice(0, -1);
        }

        var currentType: 'static' | 'optional' | 'parameter' | 'defaultValue' = 'static';
        var parentTokenIndex = -1;
        var parameterIndex = 0;
        var sectionIndex = -1;
        this.tokens = [];
        this.currentColumn = 0;
        while (this.currentColumn < this.source.length) {

            var cpa = this.codePointAt(this.source, this.currentColumn);

            var currentToken = this.tokens[parentTokenIndex];
            switch (cpa) {
                case CharacterCodes.slash:
                    sectionIndex++;
                    if (currentToken === undefined || currentToken.input.length > 1) {
                        this.tokens.push({ default: '', input: '/', isOptinal: false, regexs: [], type: 'static', parameterName: '', parameterIndex: parameterIndex, sectionIndex });
                        parentTokenIndex = this.tokens.length - 1;
                    }
                    break;
                case CharacterCodes.openBrace:
                    parameterIndex++;
                    let hasLeadingSlash = false;
                    let leadingSlashTokenIndex: number | undefined = undefined;
                    let hasLeadingStatic = false;
                    let leadingStaticTokenIndex: number | undefined = undefined;
                    if (this.tokens.length > 0) {
                        const prev = this.tokens[this.tokens.length - 1];
                        if (prev && prev.type === 'static' && prev.input === '/' && !prev.consumed) {
                            hasLeadingSlash = true;
                            leadingSlashTokenIndex = this.tokens.length - 1;
                        } else if (prev && prev.type === 'static' && prev.input !== '/' && prev.sectionIndex === sectionIndex && !prev.consumed) {
                            hasLeadingStatic = true;
                            leadingStaticTokenIndex = this.tokens.length - 1;
                        }
                    }
                    this.tokens.push({ default: undefined, input: '', isOptinal: false, regexs: [], type: 'parameter', parameterName: '', parameterIndex: parameterIndex, sectionIndex, hasLeadingSlash, leadingSlashTokenIndex, hasLeadingStatic, leadingStaticTokenIndex });
                    parentTokenIndex = this.tokens.length - 1;
                    currentType = 'parameter';
                    break;
                case CharacterCodes.closeBrace:
                    currentType = 'static';
                    parentTokenIndex = -1;
                    break;
                case CharacterCodes.colon:
                    currentType = 'defaultValue';
                    break;

                case CharacterCodes.question:
                    if (currentToken) {
                        currentToken.isOptinal = true;
                    }
                    break;
                default:
                    const ch = this.source[this.currentColumn];
                    if (currentToken) {
                        if (currentType === 'parameter') {
                            if (ch === '(') {
                                const read = readPattern(this.source, this.currentColumn);
                                if (read.end >= 0) {
                                    currentToken.pattern = read.pattern;
                                    this.currentColumn = read.end;
                                } else {
                                    currentToken.parameterName = `${currentToken.parameterName + ch}`;
                                }
                            } else if (ch === '*') {
                                currentToken.isRest = true;
                                currentToken.isOptinal = true;
                            } else if (ch === '+') {
                                currentToken.isRest = true;
                            } else {
                                currentToken.parameterName = `${currentToken.parameterName + ch}`;
                            }
                        } else if (currentType === 'defaultValue') {
                            currentToken.default = `${(currentToken.default ?? '') + ch}`;
                        } else {
                            if (currentToken.type === 'static') {
                                currentToken.input = `${currentToken.input + ch}`;
                            } else {
                                this.tokens.push({ default: undefined, input: ch, isOptinal: false, regexs: [], type: 'static', parameterName: '', parameterIndex: parameterIndex, sectionIndex });
                                parentTokenIndex = this.tokens.length - 1;
                            }
                        }
                    } else {
                        this.tokens.push({ default: undefined, input: ch, isOptinal: false, regexs: [], type: 'static', parameterName: '', parameterIndex: parameterIndex, sectionIndex });
                        parentTokenIndex = this.tokens.length - 1;
                    }
                    break;
            }
            this.currentColumn++;
        }

        const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const charClass = "[^/]";
        const literal = (s: string) => {
            if (!this._groups) return escapeRegex(s);
            this._groups.push(s);
            return `(${escapeRegex(s)})`;
        };

        for (const t of this.tokens) {
            if (t.type === 'parameter' && t.isOptinal && t.hasLeadingSlash && typeof t.leadingSlashTokenIndex === 'number') {
                const prev = this.tokens[t.leadingSlashTokenIndex];
                if (prev && prev.type === 'static' && prev.input === '/') {
                    prev.consumed = true;
                }
            }
            if (t.type === 'parameter' && t.isOptinal && t.hasLeadingStatic && typeof t.leadingStaticTokenIndex === 'number') {
                const prev = this.tokens[t.leadingStaticTokenIndex];
                if (prev && prev.type === 'static' && prev.input && prev.sectionIndex === t.sectionIndex) {
                    prev.consumed = true;
                }
            }
        }

        const escapeClassChar = (c: string) => c.replace(/[\\\]\^\-]/g, '\\$&');

        const getNextDelimChar = (idx: number): string | undefined => {
            const t = this.tokens[idx];
            for (let j = idx + 1; j < this.tokens.length; j++) {
                const nx = this.tokens[j];
                if (nx.type === 'static' && nx.sectionIndex === t.sectionIndex) {
                    if (nx.input && nx.input !== '/') {
                        return nx.input[0];
                    }
                }
                if (nx.type === 'static' && nx.input === '/') break;
            }
            return undefined;
        };
        const buildCapture = (idx: number, isOptional: boolean) => {
            const t = this.tokens[idx];
            this._groups?.push(null);
            if (t.pattern !== undefined || t.isRest) return buildPatternCapture(t);
            const delim = getNextDelimChar(idx);
            const innerClass = delim ? `[^${escapeClassChar(escapeRegex(delim))}]` : charClass;
            const quant = isOptional ? '{0,255}' : '{1,255}';
            return `(${innerClass}${quant})`;
        };

        let pattern = '^';
        for (let i = 0; i < this.tokens.length;) {
            const tok = this.tokens[i];
            if (tok.type === 'static' && tok.input === '/') {
                if (!tok.consumed) pattern += literal('/');
                i++;
                continue;
            }
            const segStart = i;
            let segEnd = i;
            while (segEnd < this.tokens.length) {
                const t = this.tokens[segEnd];
                if (t.type === 'static' && t.input === '/' && segEnd !== segStart) break;
                if (t.type === 'static' && t.input === '/' && segEnd === segStart) { segEnd++; break; }
                segEnd++;
            }
            const visited: Record<number, boolean> = {};
            let k = segStart;
            while (k < segEnd) {
                if (visited[k]) { k++; continue; }
                const t = this.tokens[k];
                if (t.type === 'static') {
                    if (!t.consumed) pattern += literal(canonicalStatic(t.input));
                    visited[k] = true;
                    k++;
                    continue;
                }
                if (t.isOptinal && !t.hasLeadingStatic) {

                    const firstIdx = k;
                    let hasDependent = false;
                    for (let jj = firstIdx + 1; jj < segEnd; jj++) {
                        const sj = this.tokens[jj];
                        const pj = this.tokens[jj + 1] as IToken | undefined;
                        if (sj && sj.type === 'static' && pj && pj.type === 'parameter' && pj.isOptinal && pj.hasLeadingStatic && typeof pj.leadingStaticTokenIndex === 'number' && pj.leadingStaticTokenIndex === jj) {
                            hasDependent = true;
                            break;
                        }
                        if (sj && sj.type === 'static' && sj.input === '/') break;
                    }

                    let groupInner = '';
                    if (t.hasLeadingSlash) groupInner += literal('/');
                    groupInner += buildCapture(firstIdx, !hasDependent);
                    visited[firstIdx] = true;
                    let j = firstIdx + 1;
                    while (j < segEnd) {
                        const sj = this.tokens[j];
                        if (sj.type === 'static' && this.tokens[j + 1] && this.tokens[j + 1].type === 'parameter') {
                            const prm = this.tokens[j + 1] as IToken;
                            if (prm.isOptinal && prm.hasLeadingStatic && typeof prm.leadingStaticTokenIndex === 'number' && prm.leadingStaticTokenIndex === j) {
                                const lit = literal(canonicalStatic(sj.input));
                                const cap = buildCapture(j + 1, true);
                                groupInner += `(?:${lit}${cap})?`;
                                visited[j] = true;
                                visited[j + 1] = true;
                                j += 2;
                                continue;
                            }
                        }
                        break;
                    }
                    pattern += `(?:${groupInner})?`;
                    k = j;
                    continue;
                } else {
                    const cap = () => buildCapture(k, t.isOptinal);
                    if (t.isOptinal) {
                        if (t.hasLeadingSlash) {
                            pattern += `(?:${literal('/')}${cap()})?`;
                        } else if (t.hasLeadingStatic && typeof t.leadingStaticTokenIndex === 'number') {
                            const prev = this.tokens[t.leadingStaticTokenIndex];
                            const lit = prev && prev.type === 'static' ? literal(canonicalStatic(prev.input)) : '';
                            pattern += `(?:${lit}${cap()})?`;
                        } else {
                            pattern += `(?:${cap()})?`;
                        }
                    } else {
                        pattern += cap();
                    }
                    visited[k] = true;
                    k++;
                }
            }
            i = segEnd;
        }

        pattern += '$';
        return new RegExp(pattern, "i");
    }
    public parameters: Record<string, any> = {};
    public exist(input: string, pageSearch?: string): boolean {
        const hashIdx = input.indexOf('#');
        const withoutHash = hashIdx >= 0 ? input.substring(0, hashIdx) : input;
        let path = withoutHash;
        let query = '';
        const qIdx = withoutHash.indexOf('?');
        if (qIdx >= 0) {
            path = withoutHash.substring(0, qIdx);
            query = withoutHash.substring(qIdx + 1);
        }

        // İstek yolundaki sondaki '/' karakterlerini yok say (kök '/' hariç):
        // '/app/' → '/app'; desen ^...$ tam eşleşme olduğundan aksi halde not-found olur.
        while (path.length > 1 && path.endsWith('/')) {
            path = path.slice(0, -1);
        }

        var tx = this.parse();
        var rx = tx.exec(path);

        if (rx) {
            var i = rx ? rx.length : 0;
            var arr = <any>[];

            this.parameters = {};
            rx?.forEach((t, indx) => {
                arr.push(t);
            })
            if (query && query.length) {
                const urlSearchParams = new URLSearchParams(query);
                const queryMap = new Map<string, string[]>();
                urlSearchParams.forEach((val, key) => {
                    const existing = queryMap.get(key) || [];
                    existing.push(val);
                    queryMap.set(key, existing);
                });
                queryMap.forEach((values, key) => {
                    if (values.length === 1) {
                        this.parameters[key] = values[0];
                    } else {
                        this.parameters[key] = values;
                    }
                });
            } else if (pageSearch) {
                const urlSearchParams = new URLSearchParams(pageSearch);
                const queryMap = new Map<string, string[]>();
                urlSearchParams.forEach((val, key) => {
                    const existing = queryMap.get(key) || [];
                    existing.push(val);
                    queryMap.set(key, existing);
                });
                queryMap.forEach((values, key) => {
                    if (values.length === 1) {
                        this.parameters[key] = values[0];
                    } else {
                        this.parameters[key] = values;
                    }
                });
            }

            if (rx.input === arr[0]) {
                rx?.forEach((t, indx) => {

                    if (indx !== 0) {
                        var all = this.tokens.find(t => t.parameterIndex == indx);
                        if (all) {
                            let val: any = typeof t === 'string' ? (all.isRest ? decodeRest(t) : decodeSegment(t)) : t;
                            if ((val === undefined || val === '') && all.isOptinal) {
                                const def = (all.default === undefined || all.default === '') ? undefined : all.default;
                                val = def;
                            }
                            if (val === undefined) {
                                this.parameters[all.parameterName] = undefined;
                            } else {
                                this.parameters[all.parameterName] = val;
                            }
                        }
                    }
                })
                /* TODO: route detayları ile ilgili mesajı Geliştirici Araçları'na gönder */
                return true;
            }
        }

        return false;
    }
    codePointAt: (s: string, i: number) =>
        number = (String.prototype as any).codePointAt ?
            (s, i) => (s as any).codePointAt(i) : function codePointAt(str, i): number {
                const size = str.length;
                if (i < 0 || i >= size) {
                    return undefined!;
                }
                const first = str.charCodeAt(i);
                if (first >= 0xD800 && first <= 0xDBFF && size > i + 1) {
                    const second = str.charCodeAt(i + 1);
                    if (second >= 0xDC00 && second <= 0xDFFF) {
                        return (first - 0xD800) * 0x400 + second - 0xDC00 + 0x10000;
                    }
                }
                return first;
            };

}