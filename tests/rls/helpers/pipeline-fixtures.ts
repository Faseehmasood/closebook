import type { Results } from "@electric-sql/pglite";
import { expect } from "vitest";
import {
  COBALT_ORG,
  type PGliteSupabaseHarness,
  SEED_USERS,
  seedCobaltRidgeOrg,
} from "./pglite-supabase-harness";

/**
 * Shared Cycle 4 fixtures. Tenant A = Cobalt Ridge Partners (non-sandbox):
 *   priya owner, marcus admin, henrik deal_lead, claire external_lp.
 * Tenant B = the seeded Kestrel Heritage Office (henrik is its owner).
 * Every entity is fictitious.
 */
export const USERS = {
  owner: SEED_USERS.priya.id,
  admin: SEED_USERS.marcus.id,
  dealLead: SEED_USERS.henrik.id,
  externalLp: SEED_USERS.claire.id,
  /** Member of no Cobalt organization row (Kestrel external / outsider for Cobalt). */
  outsider: SEED_USERS.nadia.id,
  kestrelOwner: SEED_USERS.henrik.id,
  sandboxOwner: SEED_USERS.elena.id,
} as const;

export const ORG_A = COBALT_ORG.id;
export const KESTREL_ORG = "22222222-2222-4222-8222-222222222203";
export const KESTREL_FUND = "66666666-6666-4666-8666-000000000301";
export const KESTREL_PLANNING_FUND = "66666666-6666-4666-8666-000000000302";
export const KESTREL_INSTITUTION = "77777777-7777-4777-8777-000000000301";
export const SANDBOX_ORG = "22222222-2222-4222-8222-222222222201";
export const SANDBOX_FUND = "66666666-6666-4666-8666-000000000101";
export const SANDBOX_INSTITUTION = "77777777-7777-4777-8777-000000000101";
export const RANDOM_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

export const M = 100_000_000; // $1M in cents

export interface DealJson {
  id: string;
  organization_id: string;
  fund_id: string;
  lp_institution_id: string;
  stage: string;
  open_amount_cents: number | null;
  row_version: number;
}

export interface CommitmentJson {
  id: string;
  deal_id: string;
  fund_id: string;
  amount_cents: number;
  close_number: number;
  closed_on: string;
  voided_at: string | null;
  void_reason: string | null;
}

export interface RpcResult {
  deal: DealJson;
  commitment: CommitmentJson | null;
  replayed: boolean;
}

export interface PipelineWorld {
  fundId: string;
  /** A second raising fund (for fund-wide cap tests). */
  fund2Id: string;
  planningFundId: string;
  closedFundId: string;
  archivedFundId: string;
  lp: {
    beacon: string;
    harbor: string;
    quarry: string;
    lantern: string;
    archived: string;
  };
}

let nameCounter = 0;
function uniqueName(prefix: string): string {
  nameCounter += 1;
  return `${prefix} ${nameCounter}`;
}

/** Trusted admin insert of a fictitious fund (target must stay <= cap). Returns the fund id. */
export async function insertFund(
  harness: PGliteSupabaseHarness,
  options: {
    org?: string;
    name?: string;
    status?: "planning" | "raising" | "closed" | "archived";
    targetCents?: number;
    capCents?: number | null;
  } = {},
): Promise<string> {
  const r = await harness.queryAsAdmin<{ id: string }>(
    `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents, hard_cap_cents, status)
     VALUES ($1, $2, 'buyout', 'USD', $3, $4, $5::public.fund_status) RETURNING id`,
    [
      options.org ?? ORG_A,
      options.name ?? uniqueName("QA Test Fund"),
      options.targetCents ?? 10_000_000_000,
      options.capCents ?? null,
      options.status ?? "raising",
    ],
  );
  return r.rows[0]!.id;
}

/** Trusted admin insert of a fictitious LP institution. Returns the institution id. */
export async function insertLp(
  harness: PGliteSupabaseHarness,
  options: { org?: string; name?: string; archived?: boolean } = {},
): Promise<string> {
  const r = await harness.queryAsAdmin<{ id: string }>(
    `INSERT INTO public.lp_institutions (organization_id, name, institution_type)
     VALUES ($1, $2, 'endowment') RETURNING id`,
    [options.org ?? ORG_A, options.name ?? uniqueName("Fictitious Endowment")],
  );
  const id = r.rows[0]!.id;
  if (options.archived) {
    await harness.queryAsAdmin("UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [id]);
  }
  return id;
}

/** Seeds Cobalt Ridge plus fictitious funds and institutions with trusted admin inserts. */
export async function seedPipelineWorld(harness: PGliteSupabaseHarness): Promise<PipelineWorld> {
  await seedCobaltRidgeOrg(harness);

  return {
    fundId: await insertFund(harness, { name: "QA Test Fund I", status: "raising" }),
    fund2Id: await insertFund(harness, { name: "QA Test Fund II", status: "raising" }),
    planningFundId: await insertFund(harness, { name: "QA Test Fund III", status: "planning" }),
    closedFundId: await insertFund(harness, { name: "QA Test Fund IV", status: "closed" }),
    archivedFundId: await insertFund(harness, { name: "QA Test Fund V", status: "archived" }),
    lp: {
      beacon: await insertLp(harness, { name: "Beacon Endowment" }),
      harbor: await insertLp(harness, { name: "Harbor Pension Trust" }),
      quarry: await insertLp(harness, { name: "Quarry Family Office" }),
      lantern: await insertLp(harness, { name: "Lantern Foundation" }),
      archived: await insertLp(harness, { name: "Dormant Heritage Trust", archived: true }),
    },
  };
}

type Q = PGliteSupabaseHarness["queryAsUser"];

function call(harness: PGliteSupabaseHarness, user: string, sql: string, params: unknown[]): Promise<RpcResult> {
  const q: Q = harness.queryAsUser;
  return q<{ r: RpcResult }>(user, `SELECT ${sql} AS r`, params).then((res) => res.rows[0]!.r);
}

export const rpc = {
  createDeal: (h: PGliteSupabaseHarness, user: string, org: string, fund: string, lp: string) =>
    call(h, user, "public.create_deal($1::uuid, $2::uuid, $3::uuid)", [org, fund, lp]),

  move: (
    h: PGliteSupabaseHarness,
    user: string,
    org: string,
    deal: string,
    version: number,
    stage: string,
    amount: number | null,
  ) =>
    call(h, user, "public.move_deal_stage($1::uuid, $2::uuid, $3::int, $4::public.deal_stage, $5::bigint)", [
      org,
      deal,
      version,
      stage,
      amount,
    ]),

  close: (
    h: PGliteSupabaseHarness,
    user: string,
    org: string,
    deal: string,
    version: number,
    amount: number,
    closeNumber: number,
    requestId: string,
    closedOn = "2026-12-09",
  ) =>
    call(
      h,
      user,
      "public.record_deal_close($1::uuid, $2::uuid, $3::int, $4::bigint, $5::smallint, $6::date, $7::uuid)",
      [org, deal, version, amount, closeNumber, closedOn, requestId],
    ),

  void: (h: PGliteSupabaseHarness, user: string, org: string, commitment: string, reason = "Entered in error") =>
    call(h, user, "public.void_deal_commitment($1::uuid, $2::uuid, $3::text)", [org, commitment, reason]),

  release: (h: PGliteSupabaseHarness, user: string, org: string, deal: string, version: number) =>
    call(h, user, "public.release_deal_open_amount($1::uuid, $2::uuid, $3::int)", [org, deal, version]),

  summary: async (h: PGliteSupabaseHarness, user: string, org: string, fund: string): Promise<PipelineSummary | null> => {
    const res = await h.queryAsUser<{ r: PipelineSummary | null }>(
      user,
      "SELECT public.fund_pipeline_summary($1::uuid, $2::uuid) AS r",
      [org, fund],
    );
    return res.rows[0]!.r;
  },
};

export interface PipelineSummary {
  currency: string;
  target_size_cents: number;
  hard_cap_cents: number | null;
  soft_total_cents: number;
  hard_total_cents: number;
  closed_total_cents: number;
  closes: { close_number: number; total_cents: number; commitment_count: number }[];
  deal_counts: Record<string, number>;
}

let requestCounter = 0;
/** Deterministic, unique client request ids. */
export function requestId(): string {
  requestCounter += 1;
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(requestCounter).padStart(12, "0")}`;
}

/**
 * Supported seed path for closes: the seed-only core wrapper, run as the trusted admin session.
 * (Direct INSERTs into deal_commitments are rejected for every session.)
 */
export async function seedClose(
  harness: PGliteSupabaseHarness,
  org: string,
  deal: string,
  version: number,
  amount: number,
  closeNumber: number,
  request: string,
  closedOn = "2026-12-09",
): Promise<RpcResult> {
  const res = await harness.queryAsAdmin<{ r: RpcResult }>(
    "SELECT private.seed_record_deal_close($1::uuid, $2::uuid, $3::int, $4::bigint, $5::smallint, $6::date, $7::uuid) AS r",
    [org, deal, version, amount, closeNumber, closedOn, request],
  );
  return res.rows[0]!.r;
}

/**
 * Runs ONE statement in a trusted admin transaction with the close-core flag set by hand. Only
 * for tests that must reach a trigger BELOW the close core (hard-cap trigger, table constraints):
 * the flag is what private.pipeline_apply_close sets around its own INSERT.
 */
export function queryAsAdminWithCoreFlag<TRow = Record<string, unknown>>(
  harness: PGliteSupabaseHarness,
  sql: string,
  params: unknown[] = [],
): Promise<Results<TRow>> {
  return harness.db.transaction(async (tx) => {
    await tx.exec("RESET ROLE;");
    await tx.exec(
      "SELECT set_config('request.jwt.claim.role', 'postgres', true), set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true), set_config('closebook.pipeline_close_core', 'on', true);",
    );
    return tx.query<TRow>(sql, params);
  });
}

/** Asserts a PostgreSQL error with the given SQLSTATE and message prefix. */
export async function expectPgFailure(
  operation: Promise<unknown>,
  code: string,
  prefix: string,
): Promise<void> {
  let caught: unknown = null;
  try {
    await operation;
  } catch (err) {
    caught = err;
  }
  expect(caught, `expected ${prefix} (${code}) but the call succeeded`).not.toBeNull();
  expect(caught).toMatchObject({ code, message: expect.stringMatching(new RegExp(`^${prefix}`)) });
}

/** Creates a deal for `lp` in `fund` as the owner and puts it into hard_circle with `openCents`. */
export async function hardCircleDeal(
  harness: PGliteSupabaseHarness,
  fund: string,
  lp: string,
  openCents: number,
): Promise<DealJson> {
  const created = await rpc.createDeal(harness, USERS.owner, ORG_A, fund, lp);
  const moved = await rpc.move(harness, USERS.owner, ORG_A, created.deal.id, created.deal.row_version, "hard_circle", openCents);
  return moved.deal;
}
