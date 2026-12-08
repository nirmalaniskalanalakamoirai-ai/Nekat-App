-- T-023 putaran 1, expand-only: kursor putaran job (T-010 §4.1 `job_run.cursor`) agar grup macet di depan
-- tidak membuat grup siap kelaparan (J-05 memproses grup slot bergiliran mulai dari id setelah kursor).
ALTER TABLE "job_run" ADD COLUMN "cursor" text;
