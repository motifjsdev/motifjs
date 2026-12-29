import { ServiceCollection } from '@motifx/core';

const tick = () => new Promise(r => setTimeout(r, 0));
const outcome = (p: Promise<any>) => p.then(value => value, (error: Error) => 'failed: ' + error.message);

class Session {
    constructor(public user: string) { }
}

describe('an async service whose creation fails', () => {
    let services: ServiceCollection;
    let calls: number;
    let failures: number;

    const connect = async () => {
        calls++;
        await tick();
        if (calls <= failures) throw new Error('offline ' + calls);
        return new Session('u' + calls);
    };

    beforeEach(() => {
        services = new ServiceCollection();
        calls = 0;
        failures = 1;
    });

    test.each(['addSingleton', 'addScoped'] as const)('is created again on the next request (%s)', async add => {
        services[add](Session, { useFactory: connect });
        const provider = services.buildServiceProvider();
        await expect(provider.getAsync(Session)).rejects.toThrow('offline 1');
        const session = await provider.getAsync(Session);
        expect(session.user).toBe('u2');
        expect((await provider.getAsync(Session)).user).toBe('u2');
        expect(calls).toBe(2);
        await provider.dispose();
    });

    test('keeps being tried while it fails', async () => {
        failures = 3;
        services.addSingleton(Session, { useFactory: connect });
        const provider = services.buildServiceProvider();
        const seen: any[] = [];
        for (let i = 0; i < 4; i++) seen.push(await outcome(provider.getAsync(Session)));
        expect(seen.slice(0, 3)).toEqual(['failed: offline 1', 'failed: offline 2', 'failed: offline 3']);
        expect(seen[3].user).toBe('u4');
    });

    test.each(['addSingleton', 'addScoped'] as const)('requests made during one attempt share it (%s)', async add => {
        services[add](Session, { useFactory: connect });
        const provider = services.buildServiceProvider();
        expect(await Promise.all([1, 2, 3].map(() => outcome(provider.getAsync(Session))))).toEqual(Array(3).fill('failed: offline 1'));
        expect(calls).toBe(1);
        const retried = await Promise.all([1, 2, 3].map(() => provider.getAsync(Session)));
        expect(calls).toBe(2);
        expect(new Set(retried).size).toBe(1);
    });

    test('a factory that throws before returning a promise is tried again', async () => {
        services.addSingleton('config', { useFactory: () => { calls++; if (calls === 1) throw new Error('early'); return { ready: true }; } });
        const provider = services.buildServiceProvider();
        expect(await outcome(provider.getAsync('config'))).toBe('failed: early');
        expect(await provider.getAsync('config')).toEqual({ ready: true });
    });

    test('a service that depends on it is created on the next request', async () => {
        let built = 0;
        services.addSingleton(Session, { useFactory: connect });
        services.addSingleton('inbox', { deps: [Session], useFactory: (session: Session) => { built++; return { owner: session.user }; } });
        const provider = services.buildServiceProvider();
        expect(await outcome(provider.getAsync('inbox'))).toBe('failed: offline 1');
        expect(await provider.getAsync('inbox')).toEqual({ owner: 'u2' });
        expect(built).toBe(1);
    });

    test('a user scope tries again on its own', async () => {
        services.addScoped(Session, { useFactory: connect });
        const provider = services.buildServiceProvider();
        const a = provider.createScope(), b = provider.createScope();
        expect(await outcome(a.getAsync(Session))).toBe('failed: offline 1');
        expect((await b.getAsync(Session)).user).toBe('u2');
        expect((await a.getAsync(Session)).user).toBe('u3');
    });

    test('a request made from the error handler starts a new attempt', async () => {
        services.addSingleton(Session, { useFactory: connect });
        const provider = services.buildServiceProvider();
        const session = await provider.getAsync(Session).catch(() => provider.getAsync(Session));
        expect(session.user).toBe('u2');
    });

    test('a promise given as the value keeps its result', async () => {
        const given = Promise.reject(new Error('given'));
        services.addSingleton('given', given);
        const provider = services.buildServiceProvider();
        expect(await outcome(provider.getAsync('given'))).toBe('failed: given');
        expect(await outcome(provider.getAsync('given'))).toBe('failed: given');
    });
});
