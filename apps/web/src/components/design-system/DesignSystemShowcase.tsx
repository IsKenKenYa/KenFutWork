"use client";

import { DEFAULT_APPEARANCE_SETTINGS } from "@kenfutwork/shared";
import {
  AppearanceProvider,
  Button,
  COMPONENT_THEMES,
  Input,
  OptionSelect,
  SegmentedControl,
  Switch,
  useAppearance,
  useThemeComponents,
} from "@kenfutwork/ui";
import { Suspense, useState } from "react";

const themes = COMPONENT_THEMES.map(({ id, name }) => ({
  value: id,
  label: name,
}));
const initialTheme = "zcode-classic";
const zoomOptions = ["75%", "100%", "150%"].map((value) => ({
  value,
  label: value,
}));

export function DesignSystemShowcase() {
  return (
    <AppearanceProvider
      persistCache={false}
      initialSettings={{
        ...DEFAULT_APPEARANCE_SETTINGS,
        colorMode: "light",
        lightThemeId: initialTheme,
        darkThemeId: initialTheme,
      }}
    >
      <ThemePreview />
    </AppearanceProvider>
  );
}

function ThemePreview() {
  const { activeThemeId, resolvedScheme, updateAppearance } = useAppearance();
  const { Preview } = useThemeComponents();
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState("100%");
  const [name, setName] = useState("工作台");
  const [showLabel, setShowLabel] = useState(true);

  return (
    <main className="min-h-screen bg-[var(--kf-bg)] text-[var(--kf-fg)]">
      <div className="mx-auto grid max-w-5xl gap-6 px-5 py-10">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold">组件预览</h1>
          <SegmentedControl<"light" | "dark">
            ariaLabel="明暗模式"
            value={resolvedScheme}
            options={[
              { value: "light", label: "浅色" },
              { value: "dark", label: "深色" },
            ]}
            onValueChange={(colorMode) => updateAppearance({ colorMode })}
          />
        </header>
        <div className="flex flex-wrap items-center gap-3">
          <OptionSelect
            aria-label="组件主题"
            className="h-9 min-w-40 rounded-lg border border-[var(--kf-border)] px-3 text-sm"
            value={activeThemeId}
            options={themes}
            onValueChange={(id) => {
              setExpanded(false);
              updateAppearance({ lightThemeId: id, darkThemeId: id });
            }}
          />
          <span className="text-sm text-[var(--kf-fg-muted)]">
            仅在此页生效
          </span>
        </div>
        <section
          aria-label="公共控件"
          className="grid gap-5 rounded-2xl border border-[var(--kf-border)] bg-[var(--kf-panel)] p-5"
        >
          <div className="flex flex-wrap items-center gap-4">
            <Input
              aria-label="预览文字"
              className="max-w-56"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <OptionSelect
              aria-label="预览倍率"
              className="h-9 min-w-24 rounded-lg border border-[var(--kf-border)] px-3 text-sm"
              value={zoom}
              options={zoomOptions}
              onValueChange={setZoom}
            />
            <label
              htmlFor="preview-show-zoom"
              className="flex items-center gap-2 text-sm"
            >
              <Switch
                id="preview-show-zoom"
                checked={showLabel}
                onCheckedChange={setShowLabel}
              />
              显示倍率
            </label>
            <Button
              onClick={() => {
                setName("工作台");
                setZoom("100%");
                setShowLabel(true);
              }}
            >
              重置预览
            </Button>
          </div>
          <output
            className="flex min-h-24 items-center justify-center gap-3 break-all"
            style={{ fontSize: zoom }}
          >
            {name}
            {showLabel ? ` · ${zoom}` : ""}
          </output>
        </section>
        {Preview ? (
          <>
            <Button
              className="justify-self-start"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? "收起原版组件" : "查看原版组件"}
            </Button>
            {expanded ? (
              <Suspense fallback={<span role="status">正在加载组件</span>}>
                <Preview scheme={resolvedScheme} />
              </Suspense>
            ) : null}
          </>
        ) : null}
      </div>
    </main>
  );
}
