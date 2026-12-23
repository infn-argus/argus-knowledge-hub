import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ size: vi.fn(), setSize: vi.fn(), removeSize: vi.fn(), checkModel: vi.fn(), setModel: vi.fn(), removeModel: vi.fn() }));
vi.mock("../api/client", async (original) => ({ ...(await original<typeof import("../api/client")>()), geometryApi: api }));
import { ApiError } from "../api/client";
import { SizeCard } from "../components/SizeCard";

const none = { uid: "a", key: "A", name: "Pump 1", size: null, may_edit: true };
const sizes = { sizable: true, placed: true, asset: none, product_model: { ...none, uid: "m", name: "Pump X" } };
const open = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SizeCard uid="a" /></QueryClientProvider>);

beforeEach(() => { Object.values(api).forEach((f) => f.mockReset()); });
afterEach(cleanup);

describe("the size card", () => {
  it("takes centimetres, a decimal comma too, and gives them to every unit of the model in metres", async () => {
    api.size.mockResolvedValue(sizes);
    const after = { ...sizes, product_model: { ...sizes.product_model, size: { w: 0.605, h: 1.2, d: null, bottom: 0, colour: null, source: null, version: 1, by: null, at: null } } };
    api.setSize.mockImplementation(async () => { api.size.mockResolvedValue(after); return after; });
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: "Give its size" }))[1]);
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Width (cm)"), { target: { value: "wide" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Width (cm)"), { target: { value: "60,5" } });
    fireEvent.change(screen.getByLabelText("Height (cm)"), { target: { value: "120" } });
    fireEvent.change(screen.getByLabelText("Underside above the floor (cm)"), { target: { value: "0" } });
    fireEvent.click(save);
    await waitFor(() => expect(api.setSize).toHaveBeenCalledWith("a", { scope: "product_model", w: 0.605, h: 1.2, d: null, bottom: 0, colour: null, source: null }));
    expect(await screen.findByText(/60.5 × 120 × \? cm/)).toBeTruthy();
  });

  it("reads a model first, in the unit it is likely in, and uses it turned as chosen", async () => {
    api.size.mockResolvedValue(sizes);
    api.checkModel.mockResolvedValue({ size: [600, 1200, 400], unit: "mm", triangles: 1200, images: 0, bytes: 9 });
    const after = { ...sizes, asset: { ...none, model: { name: "pump.glb", w: 0.4, h: 1.2, d: 0.6, triangles: 1200, by: null, at: null } } };
    api.setModel.mockImplementation(async () => { api.size.mockResolvedValue(after); return after; });
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: "Upload a 3D model" }))[0]);
    const file = new File(["x"], "pump.glb");
    fireEvent.change(screen.getByLabelText(/3D model/), { target: { files: [file] } });
    expect(await screen.findByText(/60 × 120 × 40 cm/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Turned"), { target: { value: "1" } });
    expect(screen.getByText(/40 × 120 × 60 cm/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
    await waitFor(() => expect(api.setModel).toHaveBeenCalledWith("a", "asset", file, "mm", 1));
    expect(await screen.findByText(/Drawn with the model pump.glb/)).toBeTruthy();
  });

  it("says why a model cannot be used", async () => {
    api.size.mockResolvedValue(sizes);
    api.checkModel.mockRejectedValue(new ApiError(422, { detail: "Not a GLB file (binary glTF, .glb)." }));
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: "Upload a 3D model" }))[0]);
    fireEvent.change(screen.getByLabelText(/3D model/), { target: { files: [new File(["x"], "a.stl")] } });
    expect((await screen.findByRole("alert")).textContent).toContain("Not a GLB");
    expect((screen.getByRole("button", { name: "Use this model" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is not there for what no plan shows, nor for a rack", async () => {
    api.size.mockResolvedValue({ ...sizes, placed: false });
    const { container } = open();
    await waitFor(() => expect(api.size).toHaveBeenCalled());
    expect(container.textContent).toBe("");
    cleanup();
    api.size.mockResolvedValue({ ...sizes, sizable: false });
    expect(open().container.textContent).toBe("");
  });
});
