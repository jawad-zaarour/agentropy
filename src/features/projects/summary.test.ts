import { describe, expect, it } from "vitest";
import { sampleInventory } from "../../lib/sample";
import { sortProjects, summariseProjects } from "./summary";

const inventory = sampleInventory();
const projects = summariseProjects(inventory);
const named = (name: string) => {
  const found = projects.find((project) => project.entity.name === name);
  if (!found) {
    throw new Error(`no project ${name}`);
  }
  return found;
};

describe("summariseProjects", () => {
  it("has one summary per project", () => {
    expect(projects).toHaveLength(inventory.entities.filter((entity) => entity.kind === "project").length);
  });

  it("counts what a project owns, by kind", () => {
    const storefront = named("storefront");
    const owned = inventory.entities.filter((entity) => entity.project === storefront.key && entity.kind !== "project");
    expect(storefront.counts.skill).toBe(owned.filter((entity) => entity.kind === "skill").length);
    expect(storefront.counts.skill).toBeGreaterThan(0);
    expect(storefront.sessions).toBe(owned.filter((entity) => entity.kind === "session").length);
    // Global items are not a project's own.
    const total = Object.values(storefront.counts).reduce((sum, count) => sum + (count ?? 0), 0);
    expect(total).toBe(owned.length);
  });

  it("knows when the folder is gone and when a session is open", () => {
    expect(named("old-prototype").folderExists).toBe(false);
    expect(named("storefront").folderExists).toBe(true);
    // The newest sample session is still being written; it belongs to storefront.
    expect(named("storefront").openNow).toBe(true);
    expect(named("infra").openNow).toBe(false);
  });

  it("reads the last activity as a time", () => {
    expect(named("storefront").lastActivityMs).toBeGreaterThan(named("old-prototype").lastActivityMs ?? 0);
  });
});

describe("sortProjects", () => {
  it("puts the most recently used first by default", () => {
    const names = sortProjects(projects, "recent").map((project) => project.entity.name);
    expect(names[0]).toBe("storefront");
    expect(names[names.length - 1]).toBe("old-prototype");
  });

  it("sorts by name and by size", () => {
    expect(sortProjects(projects, "name").map((project) => project.entity.name)).toEqual(
      projects.map((project) => project.entity.name).sort((a, b) => a.localeCompare(b)),
    );
    const sizes = sortProjects(projects, "size").map((project) => project.entity.sizeBytes);
    expect(sizes).toEqual(sizes.slice().sort((a, b) => b - a));
  });

  it("does not change the list it was given", () => {
    const before = projects.map((project) => project.entity.id);
    sortProjects(projects, "size");
    expect(projects.map((project) => project.entity.id)).toEqual(before);
  });
});
