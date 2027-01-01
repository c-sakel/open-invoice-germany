import { afterAll, beforeAll } from "vitest";
import { strictDbGuards } from "../helpers/db-guard-bypass";
import { dbGuardScenarios } from "../helpers/db-guard-scenarios";

beforeAll(() => strictDbGuards(true));
afterAll(() => strictDbGuards(false));
dbGuardScenarios("sqlite");
