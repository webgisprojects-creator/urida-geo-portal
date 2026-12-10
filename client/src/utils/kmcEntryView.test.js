import { chooseEntryView, cityForSearch, isKmcLinkSearch, NEAR_WARD_METERS } from "./kmcEntryView";

describe("chooseEntryView", () => {
  test("ward polygon unknown: leave the map alone", () => {
    expect(chooseEntryView({ hasPoint: true, wardKnown: false, insideWard: false })).toBe("none");
    expect(chooseEntryView({ hasPoint: false, wardKnown: false })).toBe("none");
  });

  test("no lat/long: fit to the ward", () => {
    expect(chooseEntryView({ hasPoint: false, wardKnown: true })).toBe("ward");
  });

  test("point inside the ward: zoom to the point", () => {
    expect(chooseEntryView({ hasPoint: true, wardKnown: true, insideWard: true })).toBe("point");
  });

  test("point just outside the ward edge still counts as the ward", () => {
    expect(
      chooseEntryView({ hasPoint: true, wardKnown: true, insideWard: false, distanceToWardM: NEAR_WARD_METERS })
    ).toBe("point");
  });

  test("point in another ward or far away: fit to the ward and warn", () => {
    expect(
      chooseEntryView({ hasPoint: true, wardKnown: true, insideWard: false, distanceToWardM: 8600 })
    ).toBe("ward-away");
    expect(chooseEntryView({ hasPoint: true, wardKnown: true, insideWard: false })).toBe("ward-away");
  });
});

describe("KMC link helpers", () => {
  test("a link with project and user is a KMC link", () => {
    expect(isKmcLinkSearch("?project_id=1&user_id=2&mode=CHAINAGE")).toBe(true);
    expect(isKmcLinkSearch("?project_id=1")).toBe(false);
    expect(isKmcLinkSearch("")).toBe(false);
  });

  test("city: explicit value wins, KMC link defaults to Kanpur, everything else keeps the app default", () => {
    expect(cityForSearch("?city=agra&project_id=1&user_id=2")).toBe("agra");
    expect(cityForSearch("?project_id=1&user_id=2")).toBe("Kanpur");
    expect(cityForSearch("?mode=CHAINAGE")).toBe("Lucknow");
    expect(cityForSearch("")).toBe("Lucknow");
  });
});
