// Upload queue: at most `concurrency` jobs at a time, started in the order added; a failed job does not stop the
// others and can be retried on its own.

export function createQueue({ run, concurrency = 3, onChange = () => {} }) {
    const all = [];
    let nextId = 1;
    let active = 0;
    let waiters = [];

    function set(job, status, fields = {}) {
        Object.assign(job, { status }, fields);
        onChange(job);
    }

    function settleIfIdle() {
        if (active === 0 && !all.some((j) => j.status === 'queued')) {
            const done = waiters;
            waiters = [];
            done.forEach((resolve) => resolve());
        }
    }

    function pump() {
        while (active < concurrency) {
            const job = all.find((j) => j.status === 'queued');
            if (!job) {
                break;
            }
            active++;
            set(job, 'running');
            Promise.resolve()
                .then(() => run(job.payload, job))
                .then((result) => set(job, 'done', { result, error: null }),
                    (error) => set(job, 'failed', { error }))
                .finally(() => {
                    active--;
                    pump();
                    settleIfIdle();
                });
        }
    }

    function enqueue(job) {
        set(job, 'queued', { result: null, error: null });
    }

    return {
        add(payloads) {
            const added = payloads.map((payload) => ({ id: nextId++, payload }));
            added.forEach((job) => {
                all.push(job);
                enqueue(job);
            });
            pump();
            return added;
        },
        retry(id) {
            const job = all.find((j) => j.id === id);
            if (job && job.status === 'failed') {
                enqueue(job);
                pump();
            }
        },
        /** Takes finished jobs off the list (never a queued or running one); returns those taken off. */
        remove(predicate) {
            const gone = all.filter((j) => j.status !== 'queued' && j.status !== 'running' && predicate(j));
            gone.forEach((j) => all.splice(all.indexOf(j), 1));
            return gone;
        },
        jobs: () => all.slice(),
        idle() {
            return new Promise((resolve) => {
                waiters.push(resolve);
                settleIfIdle();
            });
        }
    };
}
