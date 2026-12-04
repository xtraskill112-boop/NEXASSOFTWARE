#!/usr/bin/env node
/**
 * Writes .firebaserc (not kept in git): the Firebase project and the Hosting site behind the "sf360" target.
 *
 * Usage:
 *   SF360_FIREBASE_PROJECT_ID=my-project SF360_HOSTING_SITE=my-project-sf360 node scripts/prepare-deploy.mjs
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const project = (process.env.SF360_FIREBASE_PROJECT_ID ?? "").trim();
const site = (process.env.SF360_HOSTING_SITE || (project ? `${project}-sf360` : "")).trim();

if (!/^[a-z][a-z0-9-]{4,29}$/.test(project)) {
  console.error(`Set SF360_FIREBASE_PROJECT_ID to a valid Firebase project ID (got "${project}").`);
  process.exit(1);
}
if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(site)) {
  console.error(`Not a valid Hosting site name: ${site}`);
  process.exit(1);
}

const rc = { projects: { default: project }, targets: { [project]: { hosting: { sf360: [site] } } } };
writeFileSync(join(root, ".firebaserc"), JSON.stringify(rc, null, 2) + "\n");
console.log(`Prepared .firebaserc: project ${project}, site ${site}.`);
