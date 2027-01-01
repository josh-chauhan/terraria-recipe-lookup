"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import SignInDialog, { type User } from "./sign-in-dialog";

type SearchItem = {
  name: string;
  type?: string;
  image: string;
};

type Ingredient = {
  name: string;
  amount?: number;
  image: string;
};

type Recipe = {
  station: string;
  result_amount: number;
  ingredients: Ingredient[];
};

type ItemDetail = {
  name: string;
  type?: string;
  rarity?: string;
  sell_value?: string;
  research?: number;
  image: string;
  recipes: Recipe[];
  used_in: SearchItem[];
};

type Account = {
  enabled: boolean;
  google: boolean;
  user: User | null;
};

type TreeNode = {
  name: string;
  image: string;
  amount?: number;
  base_material?: boolean;
  circular?: boolean;
  truncated?: boolean;
  recipes?: Array<{
    station: string;
    result_amount: number;
    ingredients: TreeNode[];
  }>;
};

// Parse values returned from db to properly formatted text

const TYPE_LABELS: Record<string, string> = {
  accessory: "Accessory",
  ammunition: "Ammunition",
  armor: "Armor",
  bait: "Bait",
  "background object": "Background Object",
  bar: "Bar",
  block: "Block",
  boots: "Boots",
  brick: "Brick",
  "boss summon": "Boss Summon",
  consumable: "Consumable",
  crate: "Crate",
  "crafting material": "Crafting Material",
  "crafting station": "Crafting Station",
  dye: "Dye",
  "event summon": "Event Summon",
  food: "Food",
  furniture: "Furniture",
  "grab bag": "Grab Bag",
  "hair dye": "Hair Dye",
  key: "Key",
  "light pet": "Light Pet",
  "light source": "Light Source",
  mechanism: "Mechanism",
  miscellaneous: "Miscellaneous",
  "mount summon": "Mount Summon",
  "item summon": "Item Summon",
  ore: "Ore",
  "permanent booster": "Permanent Booster",
  "pet summon": "Pet Summon",
  potion: "Potion",
  seeds: "Seeds",
  set: "Set",
  shield: "Shield",
  storage: "Storage",
  tool: "Tool",
  vanity: "Vanity",
  wall: "Wall",
  weapon: "Weapon",
};

const TYPE_COMBINATIONS: Record<string, string> = {
  "armor^set": "Armor Set",
  "vanity^set": "Vanity Set",
};


// Map rarity number to color, matches in-game results

const RARITY_LABELS: Record<string, string> = {
  "0": "White",
  "1": "Blue",
  "2": "Green",
  "3": "Orange",
  "4": "Light Red",
  "5": "Pink",
  "6": "Light Purple",
  "7": "Lime",
  "8": "Yellow",
  "9": "Cyan",
  "10": "Red",
  "11": "Purple",
  "12": "Royal Blue",
  "13": "Teal/Purple",
  "14": "Ethereal",
  "15": "Black",
};

const RARITY_COLORS: Record<string, string> = {
  "-13": "#b8b8b8",
  "-12": "#ff69b4",
  "-1": "#b8b8b8",
  "0": "#ffffff",
  "1": "#9696ff",
  "2": "#96ff96",
  "3": "#ffc896",
  "4": "#ff9696",
  "5": "#ff96ff",
  "6": "#c07aff",
  "7": "#96ff00",
  "8": "#ffff00",
  "9": "#00e5ff",
  "10": "#ff4d4d",
  "11": "#ff00ff",
  "12": "#4169ff",
  "13": "#40d6bd",
  "14": "#d36bff",
  "15": "#ffffff",
};

function displayMappedValue(value: string, labels: Record<string, string>) {
  return labels[value.trim().toLowerCase()] ?? value;
}

function rarityTier(value: string) {
  const sortValue = value.match(/data-sort-value=["'](\d+)["']/i)?.[1];
  if (sortValue) {
    return String(Number(sortValue));
  }

  const rarityLevel = value.match(/rarity level:\s*(-?\d+)/i)?.[1];
  if (rarityLevel) {
    return rarityLevel;
  }

  const trimmedValue = value.trim();
  return /^-?\d+$/.test(trimmedValue) ? trimmedValue : undefined;
}

function displayType(value: string) {
  const normalized = value.trim().toLowerCase();
  if (TYPE_COMBINATIONS[normalized]) {
    return TYPE_COMBINATIONS[normalized];
  }

  return normalized
    .split("^")
    .map((part) => TYPE_LABELS[part.trim()] ?? part.trim())
    .join(", ");
}

function imageTag(image: string, className = "") {
  return (
    <Image
      src={image}
      alt=""
      aria-hidden="true"
      width={64}
      height={64}
      unoptimized
      className={className}
      onError={(event) => {
        const target = event.currentTarget;
        const src = target.getAttribute("src") || "";
        if (src.endsWith(".png") && !target.dataset.triedGif) {
          target.dataset.triedGif = "1";
          target.src = src.slice(0, -4) + ".gif";
          return;
        }
        target.style.visibility = "hidden";
      }}
    />
  );
}

export default function Home() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchItem[]>([]);
  const [searchStatus, setSearchStatus] = useState("");
  const [searchFailed, setSearchFailed] = useState(false);
  const [selectedItem, setSelectedItem] = useState<ItemDetail | null>(null);
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [loadingItem, setLoadingItem] = useState(false);
  const [loadingTree, setLoadingTree] = useState(false);
  const [itemError, setItemError] = useState("");
  const [healthStatus, setHealthStatus] = useState<"checking" | "ready" | "error">("checking");
  const [showWakeBanner, setShowWakeBanner] = useState(false);
  const [healthCheckAttempt, setHealthCheckAttempt] = useState(0);
  const [account, setAccount] = useState<Account | null>(null);
  const [stars, setStars] = useState<SearchItem[]>([]);
  const [showStars, setShowStars] = useState(false);
  const [showSignIn, setShowSignIn] = useState(false);
  const [signInNotice, setSignInNotice] = useState("");
  const [accountError, setAccountError] = useState("");
  const suppressSearchRef = useRef(false);
  const searchAbortControllerRef = useRef<AbortController | null>(null);
  const serverRespondedRef = useRef(false);
  const markServerReady = useCallback(() => {
    serverRespondedRef.current = true;
    setHealthStatus("ready");
    setShowWakeBanner(false);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const bannerTimer = window.setTimeout(() => setShowWakeBanner(true), 1500);

    const checkHealth = async () => {
      if (!serverRespondedRef.current) {
        setHealthStatus("checking");
      }
      try {
        const response = await fetch("/api/health", { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`Health check failed with status ${response.status}`);
        }
        if (active) {
          markServerReady();
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        console.error("Health check failed", error);
        if (active && !serverRespondedRef.current) {
          setShowWakeBanner(true);
          setHealthStatus("error");
        }
      } finally {
        window.clearTimeout(bannerTimer);
      }
    };

    void checkHealth();
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(bannerTimer);
    };
  }, [healthCheckAttempt, markServerReady]);

  const loadStars = useCallback(async () => {
    try {
      const res = await fetch("/api/stars");
      if (!res.ok) {
        throw new Error(`Loading stars failed with status ${res.status}`);
      }
      setStars((await res.json()) as SearchItem[]);
    } catch (error) {
      console.error(error);
      setAccountError("Couldn’t load your starred items. Refresh to try again.");
    }
  }, []);

  useEffect(() => {
    const loadAccount = async () => {
      try {
        const res = await fetch("/api/auth/me");
        if (!res.ok) {
          throw new Error(`Loading account failed with status ${res.status}`);
        }
        const nextAccount = (await res.json()) as Account;
        setAccount(nextAccount);
        if (nextAccount.user) {
          await loadStars();
        }
        if (new URLSearchParams(window.location.search).get("signin") === "failed") {
          window.history.replaceState(null, "", "/");
          setSignInNotice("Google sign-in didn’t finish. Please try again.");
          setShowSignIn(true);
        }
      } catch (error) {
        console.error(error);
      }
    };
    void loadAccount();
  }, [healthCheckAttempt, loadStars]);

  const openSignIn = (notice = "") => {
    setSignInNotice(notice);
    setShowSignIn(true);
  };

  const handleSignedOut = () => {
    setAccount((current) => current && { ...current, user: null });
    setStars([]);
    setShowStars(false);
    setAccountError("");
  };

  const signOut = async () => {
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) {
        throw new Error(`Sign-out failed with status ${res.status}`);
      }
      handleSignedOut();
    } catch (error) {
      console.error(error);
      setAccountError("Couldn’t sign you out. Please try again.");
    }
  };

  const toggleStar = async (item: SearchItem) => {
    if (!account?.user) {
      openSignIn("Sign in to star items.");
      return;
    }
    const starred = stars.some((star) => star.name === item.name);
    setAccountError("");
    try {
      const res = await fetch(`/api/stars/${encodeURIComponent(item.name)}`, {
        method: starred ? "DELETE" : "PUT",
      });
      if (res.status === 401) {
        handleSignedOut();
        openSignIn("You’ve been signed out. Please sign in again.");
        return;
      }
      if (!res.ok) {
        throw new Error(`Updating star failed with status ${res.status}`);
      }
      setStars((current) => {
        const others = current.filter((star) => star.name !== item.name);
        return starred ? others : [{ name: item.name, image: item.image }, ...others];
      });
    } catch (error) {
      console.error(error);
      setAccountError(`Couldn’t update the star for ${item.name}. Please try again.`);
    }
  };

  const selectedIsStarred = stars.some((star) => star.name === selectedItem?.name);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }

    if (suppressSearchRef.current) {
      suppressSearchRef.current = false;
      return;
    }

    searchAbortControllerRef.current?.abort();
    const controller = new AbortController();
    searchAbortControllerRef.current = controller;

    const timer = window.setTimeout(async () => {
      setSearchStatus("Searching…");
      setSearchFailed(false);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Search failed with status ${res.status}`);
        }
        const items = (await res.json()) as SearchItem[];
        if (!controller.signal.aborted) {
          markServerReady();
          setResults(items);
          setSearchStatus(
            items.length === 0
              ? "No matching items found."
              : `${items.length} ${items.length === 1 ? "suggestion" : "suggestions"} found.`,
          );
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        console.error("Search failed", error);
        setResults([]);
        setSearchStatus("Search failed. Check your connection and try again.");
        setSearchFailed(true);
      }
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, markServerReady]);

  const selectSearchItem = (name: string) => {
    // The search effect only runs, and resets this, when the query changes.
    suppressSearchRef.current = name !== query;
    setQuery(name);
    setResults([]);
    setSearchStatus("");
    setSearchFailed(false);
    void loadItem(name);
  };

  const loadItem = async (name: string) => {
    setLoadingItem(true);
    setItemError("");
    setSearchStatus("");
    setSearchFailed(false);
    try {
      const res = await fetch(`/api/item/${encodeURIComponent(name)}`);
      if (!res.ok) {
        setSelectedItem(null);
        setItemError(`Couldn’t load ${name}. Try another search or check your connection.`);
        return;
      }
      const item = (await res.json()) as ItemDetail;
      markServerReady();
      setSelectedItem(item);
      await loadTree(name);
    } catch (error) {
      console.error(error);
      setSelectedItem(null);
      setItemError(`Couldn’t load ${name}. Try another search or check your connection.`);
    } finally {
      setLoadingItem(false);
    }
  };

  const loadTree = async (name: string) => {
    setLoadingTree(true);
    try {
      const res = await fetch(`/api/tree/${encodeURIComponent(name)}`);
      if (!res.ok) {
        throw new Error(`Ingredient tree request failed with status ${res.status}`);
      }
      const nextTree = (await res.json()) as TreeNode;
      markServerReady();
      setTree(nextTree);
    } catch (error) {
      console.error(error);
      setTree(null);
    } finally {
      setLoadingTree(false);
    }
  };

  const renderTreeNode = (node: TreeNode, isRoot = false) => {
    if (node.base_material || (!node.recipes && !node.circular && !node.truncated)) {
      return (
        <div className="tree-node-leaf ingredient-row" key={`${node.name}-${node.amount ?? "leaf"}`}>
          {imageTag(node.image, "tree-item-icon")}
          <span>{node.name}</span>
          <span className="tree-base">base material</span>
        </div>
      );
    }

    if (node.circular || node.truncated) {
      return (
        <div className="ingredient-row" key={`${node.name}-${node.amount ?? "mark"}`}>
          {imageTag(node.image, "tree-item-icon")}
          <span>{node.name}</span>
          <span className="tree-base">{node.circular ? "(already shown above)" : "(tree truncated)"}</span>
        </div>
      );
    }

    const details = (
      <details className="tree-node" key={`${node.name}-details`} open={isRoot}>
        <summary>
          {imageTag(node.image, "tree-item-icon")}
          <span>{node.name}</span>
        </summary>
        {node.recipes?.map((recipe, index) => (
          <div key={`${node.name}-recipe-${index}`}>
            <div className="tree-station">
              {node.recipes && node.recipes.length > 1 ? `Option ${index + 1} — at ${recipe.station}` : `at ${recipe.station}`}
            </div>
            {recipe.ingredients.map((ingredient) => renderTreeNode(ingredient, false))}
          </div>
        ))}
      </details>
    );

    return details;
  };

  return (
    <div className="app-frame">
      <header className="site-header">
        {account?.enabled && (
          <div className="account-bar">
            {account.user ? (
              <>
                <span className="account-email">{account.user.email}</span>
                <button
                  className="account-button"
                  type="button"
                  aria-expanded={showStars}
                  onClick={() => setShowStars(!showStars)}
                >
                  ★ Starred ({stars.length})
                </button>
                <button className="account-button" type="button" onClick={() => void signOut()}>Sign Out</button>
              </>
            ) : (
              <button className="account-button" type="button" onClick={() => openSignIn()}>Sign In</button>
            )}
          </div>
        )}
        <div className="title-lockup">
          <Image
            src="/picksaw_sprite.png"
            alt=""
            aria-hidden="true"
            width={598}
            height={598}
            unoptimized
            className="title-pickaxe"
          />
          <h1>Terraria Recipe Lookup</h1>
          <Image
            src="/title-character.png"
            alt=""
            aria-hidden="true"
            width={814}
            height={888}
            unoptimized
            className="title-character"
          />
        </div>
        <p className="subtitle">Search any item to see how to craft it, what it&apos;s used in, and its full ingredient tree.</p>
      </header>

      <a className="skip-link" href="#main-content">Skip to Main Content</a>

      <main id="main-content" tabIndex={-1}>
        <div className="page-content">
          {(showWakeBanner || healthStatus === "error") && healthStatus !== "ready" && (
            <div
              className={`wake-banner${healthStatus === "error" ? " wake-banner-error" : ""}`}
              role="status"
              aria-live="polite"
            >
              {healthStatus === "checking" ? (
                <>
                  <span className="wake-spinner" aria-hidden="true" />
                  <span>Starting the server and checking the database…</span>
                </>
              ) : (
                <>
                  <span>Couldn&apos;t reach the server. Please try again.</span>
                  <button
                    className="wake-retry"
                    type="button"
                    onClick={() => setHealthCheckAttempt((attempt) => attempt + 1)}
                  >
                    Retry Connection
                  </button>
                </>
              )}
            </div>
          )}

          <div className="search-wrap">
            <label className="sr-only" htmlFor="search-input">Search Terraria items</label>
            <input
              id="search-input"
              name="item-search"
              type="text"
              aria-describedby="search-status"
              value={query}
              onChange={(event) => {
                const nextQuery = event.target.value;
                setQuery(nextQuery);
                setResults([]);
                setSearchStatus("");
                setSearchFailed(false);
              }}
              placeholder="Search an item, e.g. Muramasa, Iron Anvil, Zenith…"
              autoComplete="off"
            />

            <p
              id="search-status"
              className={
                searchFailed
                  ? "search-error"
                  : searchStatus === "No matching items found."
                    ? "search-empty"
                    : "sr-only"
              }
              role="status"
            >
              {searchStatus}
            </p>

            {results.length > 0 && query.trim() && (
              <ul id="search-results" className="search-results" aria-label="Search suggestions">
                {results.map((item) => (
                  <li key={item.name}>
                    <button
                      className="search-result-item"
                      type="button"
                      onClick={() => selectSearchItem(item.name)}
                    >
                      {imageTag(item.image, "search-item-img")}
                      <span className="search-result-name">{item.name}</span>
                      {item.type ? <span className="type">{displayType(item.type)}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {accountError && <p className="item-error" role="alert">{accountError}</p>}

          {showStars && (
            <section className="recipe-card" aria-label="Starred items">
              {stars.length === 0 ? (
                <p className="muted">No starred items yet. Open an item and press its star.</p>
              ) : (
                <div className="used-in-grid">
                  {stars.map((item) => (
                    <button
                      className="used-in-chip"
                      type="button"
                      key={item.name}
                      onClick={() => selectSearchItem(item.name)}
                    >
                      {imageTag(item.image, "used-item-icon")}
                      <span>{item.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {loadingItem && <p className="loading-message muted" role="status">Loading {query}…</p>}

          {itemError && <p className="item-error" role="alert">{itemError}</p>}

          {!selectedItem && !loadingItem && !itemError && (
            <div className="empty-state">
              <p>Start typing above to look up an item.</p>
            </div>
          )}

          {selectedItem && (
            <div className="item-panel">
            <div className="item-content">
              <div className="item-header">
                {imageTag(selectedItem.image, "item-header-img")}
                <div>
                  <h2>{selectedItem.name}</h2>
                  <div className="item-meta">
                    {selectedItem.type && (
                      <span className="item-meta-chip">
                        <strong>Type:</strong> {displayType(selectedItem.type)}
                      </span>
                    )}
                    {selectedItem.rarity && (
                      <span className="item-meta-chip">
                        <strong>Rarity:</strong>{" "}
                        <span
                          className="rarity-value"
                          style={{ color: RARITY_COLORS[rarityTier(selectedItem.rarity) ?? ""] }}
                        >
                          {displayMappedValue(selectedItem.rarity, RARITY_LABELS)}
                        </span>
                      </span>
                    )}
                    {selectedItem.sell_value && (
                      <span className="item-meta-chip">
                        <strong>Sell:</strong> {selectedItem.sell_value}
                      </span>
                    )}
                    {!selectedItem.type && !selectedItem.rarity && !selectedItem.sell_value && (
                      <span>No extra stats on file</span>
                    )}
                  </div>
                </div>
                {account?.enabled && (
                  <button
                    className="star-button"
                    type="button"
                    aria-label={`Star ${selectedItem.name}`}
                    aria-pressed={selectedIsStarred}
                    onClick={() => void toggleStar(selectedItem)}
                  >
                    {selectedIsStarred ? "★" : "☆"}
                  </button>
                )}
              </div>

              <section>
                <h2>Crafting Recipe</h2>
                {selectedItem.recipes.length === 0 ? (
                  <p className="muted">This item has no known crafting recipe (it may be found, dropped, bought, or otherwise obtained instead).</p>
                ) : (
                  selectedItem.recipes.map((recipe, index) => (
                    <div className="recipe-card" key={`${selectedItem.name}-recipe-${index}`}>
                      <div className="recipe-station">
                        Crafted at: {recipe.station}{recipe.result_amount > 1 ? ` (yields ${recipe.result_amount})` : ""}
                      </div>
                      {recipe.ingredients.map((ingredient) => (
                        <div className="ingredient-row" key={`${ingredient.name}-${ingredient.amount ?? "mat"}`}>
                          {imageTag(ingredient.image, "ingredient-icon")}
                          {ingredient.amount != null && (
                            <span className="amount">{ingredient.amount}x</span>
                          )}
                          <button
                            className="ingredient-lookup"
                            type="button"
                            onClick={() => {
                              setQuery(ingredient.name);
                              void loadItem(ingredient.name);
                            }}
                          >
                            {ingredient.name}
                          </button>
                        </div>
                      ))}
                    </div>
                  ))
                )}
              </section>

              <section>
                <h2>Used In</h2>
                {selectedItem.used_in.length === 0 ? (
                  <p className="muted">Not used as an ingredient in any known recipe.</p>
                ) : (
                  <div className="used-in-grid">
                    {selectedItem.used_in.map((item) => (
                      <button
                        className="used-in-chip"
                        type="button"
                        key={item.name}
                        onClick={() => {
                          setQuery(item.name);
                          void loadItem(item.name);
                        }}
                      >
                        {imageTag(item.image, "used-item-icon")}
                        <span>{item.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <h2>Full Ingredient Tree</h2>
                <p className="hint">Expand to see raw materials needed all the way down.</p>
                {loadingTree ? (
                  <p className="muted" role="status">Loading Tree…</p>
                ) : tree ? (
                  renderTreeNode(tree, true)
                ) : (
                  <p className="muted">Couldn’t load the crafting tree. Try selecting the item again.</p>
                )}
              </section>
            </div>
          </div>
          )}
        </div>
      </main>

      {showSignIn && account && (
        <SignInDialog
          google={account.google}
          notice={signInNotice}
          onClose={() => setShowSignIn(false)}
          onSignedIn={(user) => {
            setAccount({ ...account, user });
            setShowSignIn(false);
            void loadStars();
          }}
        />
      )}

      <footer>
        <p>
          Data sourced from the <a href="https://terraria.wiki.gg" target="_blank" rel="noopener noreferrer">Official Terraria Wiki</a> (CC BY-NC-SA 4.0). Not affiliated with Re-Logic.
        </p>
        <a
          className="footer-github"
          href="https://github.com/josh-chauhan"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Visit Josh Chauhan on GitHub"
          title="GitHub profile"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.09-.745.083-.729.083-.729 1.205.084 1.84 1.237 1.84 1.237 1.07 1.834 2.807 1.304 3.492.997.108-.775.418-1.305.762-1.605-2.665-.3-5.466-1.334-5.466-5.93 0-1.31.467-2.38 1.235-3.22-.124-.303-.535-1.523.117-3.176 0 0 1.008-.322 3.3 1.23a11.5 11.5 0 0 1 6.006 0c2.29-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.873.12 3.176.77.84 1.233 1.91 1.233 3.22 0 4.61-2.805 5.625-5.475 5.92.43.37.823 1.102.823 2.222 0 1.604-.015 2.896-.015 3.29 0 .322.216.694.825.576A12.005 12.005 0 0 0 24 12.297c0-6.627-5.373-12-12-12z"/>
          </svg>
          <span>@josh-chauhan</span>
        </a>
      </footer>
    </div>
  );
}
