import { afterEach, describe, expect, it, vi } from "vitest";
import { createCroppedAvatar } from "./cropImage";

afterEach(() => vi.unstubAllGlobals());

describe("recorte da foto", () => {
  it.each([
    ["image/webp", "avatar.webp"],
    ["image/png", "avatar.png"],
  ])("preserva o formato produzido pelo navegador (%s)", async (type, filename) => {
    const blob = new Blob(["image"], { type });
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) { this.onload?.(); }
    }
    vi.stubGlobal("Image", FakeImage);
    vi.stubGlobal("document", {
      createElement: () => ({
        getContext: () => ({ drawImage: vi.fn() }),
        toBlob: (callback: (result: Blob) => void) => callback(blob),
      }),
    });

    const file = await createCroppedAvatar("imagem", { x: 0, y: 0, width: 100, height: 100 });
    expect(file.type).toBe(type);
    expect(file.name).toBe(filename);
    expect(await file.text()).toBe("image");
  });
});
