/**
 * What a kit tooltip does for a pointer, a finger, the keyboard and a screen
 * reader, and what it puts in the page at rest.
 *
 * A table row holds about nine tooltips, nearly all of them never opened. Each
 * used to mount everything it opens with, fourteen components, so drawing a
 * page of rows was mostly drawing tooltips that were not there. They now mount
 * that on the first hover or focus: everything else here holds either way.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";

let mockRoots = 0;
jest.mock("@radix-ui/react-tooltip", () => {
    const actual = jest.requireActual("@radix-ui/react-tooltip");
    const Root = (props: React.ComponentProps<typeof actual.Root>) => {
        React.useEffect(() => {
            mockRoots++;
        }, []);
        return <actual.Root {...props}/>;
    };
    return { ...actual, Root };
});

import { Tooltip, TooltipProvider, type TooltipProps } from "../src/components/Tooltip";

// jsdom has no PointerEvent, and without one a pointer's type is lost.
if (typeof window.PointerEvent === "undefined") {
    class TestPointerEvent extends MouseEvent {
        pointerType: string;
        constructor(type: string, init: PointerEventInit = {}) {
            super(type, init);
            this.pointerType = init.pointerType ?? "";
        }
    }
    Object.defineProperty(window, "PointerEvent", { value: TestPointerEvent, configurable: true });
}

let mounts = 0;
const Probe = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<"button">>(function Probe(props, ref) {
    React.useEffect(() => {
        mounts++;
    }, []);
    return <button type="button" ref={ref} {...props}/>;
});

function show(props: Partial<TooltipProps> = {}, button: React.ComponentPropsWithoutRef<"button"> = {}) {
    const view = (given: Partial<TooltipProps>) => <TooltipProvider>
        <Tooltip title="Delete the row" asChild={true} {...given}><Probe {...button}>x</Probe></Tooltip>
        <Tooltip title="Next one" asChild={true}><button type="button">next</button></Tooltip>
    </TooltipProvider>;
    const rendered = render(view(props));
    return { ...rendered, again: (given: Partial<TooltipProps>) => rendered.rerender(view(given)), trigger: screen.getByText("x") };
}

const tip = () => screen.queryByRole("tooltip");
const pass = (ms: number) => act(() => {
    jest.advanceTimersByTime(ms);
});
const mouse = { pointerType: "mouse" };

beforeEach(() => {
    mounts = 0;
    mockRoots = 0;
    jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

describe("a tooltip at rest", () => {
    it("adds its state to the wrapped element, and nothing else", () => {
        const { container } = render(<>
            <Tooltip title="A" asChild={true}><button type="button" className="mine" aria-describedby="help">x</button></Tooltip>
            <Tooltip title="B" asChild={true}><button type="button" data-state="open">x</button></Tooltip>
            <Tooltip title="C" className="wrap" style={{ width: 10 }}><span>x</span></Tooltip>
        </>);
        expect(container.innerHTML).toBe(
            "<button type=\"button\" class=\"mine\" aria-describedby=\"help\" data-state=\"closed\">x</button>" +
            "<button type=\"button\" data-state=\"open\">x</button>" +
            "<div style=\"width: 10px;\" class=\"wrap\" data-state=\"closed\"><span>x</span></div>");
    });

    it("is the same markup from a server", () => {
        expect(renderToString(<Tooltip title="A" asChild={true}><button type="button">x</button></Tooltip>))
            .toBe("<button type=\"button\" data-state=\"closed\">x</button>");
    });

    it("hands the wrapped element to its own ref", () => {
        const ref = React.createRef<HTMLButtonElement>();
        render(<Tooltip title="A" asChild={true}><button type="button" ref={ref}>x</button></Tooltip>);
        expect(ref.current).toBe(screen.getByText("x"));
    });
});

describe("a tooltip under a pointer", () => {
    it("opens after its delay, and not when the pointer left before", () => {
        const { trigger } = show();
        fireEvent.pointerMove(trigger, mouse);
        pass(600);
        expect(tip()).toBeNull();
        fireEvent.pointerLeave(trigger, mouse);
        pass(2000);
        expect(tip()).toBeNull();

        fireEvent.pointerMove(trigger, mouse);
        fireEvent.pointerMove(trigger, mouse);
        pass(649);
        expect(tip()).toBeNull();
        pass(1);
        expect(tip()?.textContent).toContain("Delete the row");
        expect(trigger.getAttribute("data-state")).toBe("delayed-open");
    });

    it("keeps to its own delay", () => {
        const { trigger } = show({ delayDuration: 50 });
        fireEvent.pointerMove(trigger, mouse);
        pass(49);
        expect(tip()).toBeNull();
        pass(1);
        expect(tip()).not.toBeNull();
    });

    it("opens at once beside one that has just closed", () => {
        const { trigger } = show();
        fireEvent.focus(trigger);
        fireEvent.blur(trigger);
        const next = screen.getByText("next");
        fireEvent.pointerMove(next, mouse);
        expect(tip()?.textContent).toContain("Next one");
        expect(next.getAttribute("data-state")).toBe("instant-open");
    });

    it("closes when pressed, and the focus of that press does not open it again", () => {
        const { trigger } = show();
        fireEvent.pointerMove(trigger, mouse);
        pass(650);
        expect(tip()).not.toBeNull();
        fireEvent.pointerDown(trigger, mouse);
        fireEvent.focus(trigger);
        expect(tip()).toBeNull();
        fireEvent.pointerUp(trigger, mouse);
        fireEvent.click(trigger);
        pass(2000);
        expect(tip()).toBeNull();
    });

    it("does not open for the focus of a press that came first", () => {
        const { trigger } = show();
        fireEvent.pointerDown(trigger, mouse);
        fireEvent.focus(trigger);
        pass(2000);
        expect(tip()).toBeNull();
        fireEvent.pointerUp(trigger, mouse);
        fireEvent.blur(trigger);
        // Nor does that press outlast itself.
        fireEvent.focus(trigger);
        expect(tip()).not.toBeNull();
    });

    it("ignores a finger that moves, and is closed after a tap", () => {
        const { trigger } = show();
        fireEvent.pointerMove(trigger, { pointerType: "touch" });
        pass(2000);
        expect(tip()).toBeNull();
        fireEvent.pointerDown(trigger, { pointerType: "touch" });
        fireEvent.pointerUp(trigger, { pointerType: "touch" });
        fireEvent.focus(trigger);
        fireEvent.click(trigger);
        pass(2000);
        expect(tip()).toBeNull();
    });
});

describe("a tooltip and the focus a closing panel gives back", () => {
    // jsdom does not know what the last input was; the browser does.
    const focusedAfter = (visible: boolean) => {
        const { trigger } = show();
        const matches = trigger.matches.bind(trigger);
        jest.spyOn(trigger, "matches").mockImplementation((selector) => selector === ":focus-visible" ? visible : matches(selector));
        act(() => trigger.focus());
        pass(2000);
    };

    it("stays shut when the panel was closed with a finger or the mouse", () => {
        // Nothing hovers on a phone, so nothing took the tooltip away again.
        focusedAfter(false);
        expect(tip()).toBeNull();
    });

    it("opens when the panel was closed from the keyboard", () => {
        focusedAfter(true);
        expect(tip()?.textContent).toContain("Delete the row");
    });
});

describe("a tooltip and the keyboard", () => {
    it("opens at once on focus, describes the element, and closes on Escape or on leaving", async () => {
        jest.useRealTimers();
        const user = userEvent.setup();
        const { trigger } = show();
        await user.tab();
        expect(document.activeElement).toBe(trigger);
        const id = tip()?.id;
        expect(id).toBeTruthy();
        expect(trigger.getAttribute("aria-describedby")).toBe(id);
        expect(trigger.getAttribute("data-state")).toBe("instant-open");

        await user.keyboard("{Escape}");
        expect(tip()).toBeNull();
        expect(trigger.hasAttribute("aria-describedby")).toBe(false);
        expect(trigger.getAttribute("data-state")).toBe("closed");
        expect(document.activeElement).toBe(trigger);

        await user.tab();
        expect(screen.getAllByRole("tooltip")).toHaveLength(1);
        expect(tip()?.textContent).toContain("Next one");
        await user.tab({ shift: true });
        expect(tip()?.textContent).toContain("Delete the row");
    });

    it("adds to a description the element has", () => {
        const { trigger } = show({}, { "aria-describedby": "help" });
        fireEvent.focus(trigger);
        expect(trigger.getAttribute("aria-describedby")).toBe(`help ${tip()?.id}`);
    });

    it("opens on an element focused as it is mounted", () => {
        function Focused() {
            const ref = React.useRef<HTMLButtonElement>(null);
            React.useLayoutEffect(() => ref.current?.focus(), []);
            return <Tooltip title="Here" asChild={true}><button type="button" ref={ref}>x</button></Tooltip>;
        }
        render(<Focused/>);
        expect(tip()?.textContent).toContain("Here");
    });

    it("keeps the element, its focus and its state as it opens and closes", () => {
        const { trigger } = show();
        act(() => trigger.focus());
        expect(tip()).not.toBeNull();
        expect(screen.getByText("x")).toBe(trigger);
        expect(document.activeElement).toBe(trigger);
        act(() => trigger.blur());
        expect(screen.getByText("x")).toBe(trigger);
        expect(mounts).toBe(1);
    });
});

describe("a tooltip and its owner", () => {
    it("calls the element's own handlers", () => {
        const calls: string[] = [];
        const { trigger } = show({}, {
            onPointerMove: () => calls.push("move"),
            onPointerDown: () => calls.push("down"),
            onFocus: () => calls.push("focus"),
            onClick: () => calls.push("click"),
            onBlur: () => calls.push("blur"),
            onPointerLeave: () => calls.push("leave")
        });
        fireEvent.pointerMove(trigger, mouse);
        fireEvent.pointerDown(trigger, mouse);
        fireEvent.focus(trigger);
        fireEvent.pointerUp(trigger, mouse);
        fireEvent.click(trigger);
        fireEvent.blur(trigger);
        fireEvent.pointerLeave(trigger, mouse);
        expect(calls).toEqual(["move", "down", "focus", "click", "blur", "leave"]);
    });

    it("may be open from the start", () => {
        const { trigger } = show({ defaultOpen: true });
        expect(tip()?.textContent).toContain("Delete the row");
        expect(trigger.getAttribute("aria-describedby")).toBe(tip()?.id);
        fireEvent.click(trigger);
        expect(tip()).toBeNull();
    });

    it("does not open when only its starting state changes", () => {
        const { again, trigger } = show({ defaultOpen: false });
        again({ defaultOpen: true });
        expect(tip()).toBeNull();
        fireEvent.pointerMove(trigger, mouse);
        expect(tip()).toBeNull();
    });

    it("is open while told so, and asks to change", () => {
        const onOpenChange = jest.fn();
        const { again, trigger } = show({ open: false, onOpenChange });
        fireEvent.focus(trigger);
        expect(onOpenChange.mock.calls).toEqual([[true]]);
        expect(tip()).toBeNull();
        again({ open: true, onOpenChange });
        expect(tip()).not.toBeNull();
        fireEvent.click(trigger);
        expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
        expect(tip()).not.toBeNull();
        again({ open: false, onOpenChange });
        expect(tip()).toBeNull();
        expect(mounts).toBe(1);
    });

    it("says its new title while open, and is gone with its element", () => {
        const { again, trigger, unmount } = show();
        fireEvent.focus(trigger);
        again({ title: "Delete two rows" });
        expect(tip()?.textContent).toContain("Delete two rows");
        unmount();
        expect(tip()).toBeNull();
    });

    it("follows an element that was replaced", () => {
        const view = (key: string) => <TooltipProvider>
            <Tooltip title="Delete" asChild={true}><button key={key} type="button">{key}</button></Tooltip>
        </TooltipProvider>;
        const { rerender } = render(view("one"));
        fireEvent.focus(screen.getByText("one"));
        fireEvent.blur(screen.getByText("one"));
        rerender(view("two"));
        fireEvent.focus(screen.getByText("two"));
        expect(screen.getByText("two").getAttribute("aria-describedby")).toBe(tip()?.id);
    });
});

describe("a tooltip whose element comes and goes", () => {
    const view = (there: boolean, props: Partial<TooltipProps> = {}) => <TooltipProvider>
        <Tooltip title="Delete" asChild={true} {...props}>{there ? <button type="button">x</button> : null}</Tooltip>
    </TooltipProvider>;

    // Left open with nothing to stand beside, it stood in the page's corner.
    it("is gone with it, and opens for the next one", async () => {
        const { rerender } = render(view(true));
        fireEvent.focus(screen.getByText("x"));
        expect(tip()).not.toBeNull();
        await act(async () => rerender(view(false)));
        expect(tip()).toBeNull();
        await act(async () => rerender(view(true)));
        expect(tip()).toBeNull();
        fireEvent.focus(screen.getByText("x"));
        expect(screen.getByText("x").getAttribute("aria-describedby")).toBe(tip()?.id);
    });

    it("does not open once it has gone, for a pointer that rested on it", async () => {
        const { rerender } = render(view(true));
        fireEvent.pointerMove(screen.getByText("x"), mouse);
        pass(300);
        await act(async () => rerender(view(false)));
        pass(2000);
        expect(tip()).toBeNull();
    });

    it("opens beside an element that comes later, when it is to be open", async () => {
        const { rerender } = render(view(false, { open: true }));
        await act(async () => rerender(view(true, { open: true })));
        expect(screen.getByText("x").getAttribute("aria-describedby")).toBe(tip()?.id);
        expect(tip()).not.toBeNull();
    });
});

describe("a pointer that crosses the element", () => {
    const pointer = (type: string, init: PointerEventInit = {}) => new PointerEvent(type, { bubbles: true, ...mouse, ...init });

    it("opens nothing when it has left within a frame", () => {
        const { trigger } = show();
        act(() => {
            trigger.dispatchEvent(pointer("pointermove"));
            // React hears of a leave through the `pointerout` before it.
            trigger.dispatchEvent(pointer("pointerout", { relatedTarget: document.body }));
        });
        pass(2000);
        expect(tip()).toBeNull();
    });

    // One render later, a pointer on its way across a table has left the
    // element, and the tooltip that opens there stays open behind it.
    it("is known to the tooltip with its first event, not a render later", () => {
        const { trigger } = show();
        act(() => {
            trigger.dispatchEvent(pointer("pointermove"));
            expect(mockRoots).toBeGreaterThan(0);
        });
    });
});

it("mounts what it opens with on the first hover or focus, for that tooltip only", () => {
    mockRoots = 0;
    render(<TooltipProvider>{Array.from({ length: 100 }, (_, i) =>
        <Tooltip key={i} title={`Action ${i}`} asChild={true}><button type="button">{`action ${i}`}</button></Tooltip>)}
    </TooltipProvider>);
    expect(mockRoots).toBe(0);

    fireEvent.focus(screen.getByText("action 7"));
    expect(tip()?.textContent).toContain("Action 7");
    fireEvent.blur(screen.getByText("action 7"));
    fireEvent.pointerMove(screen.getByText("action 8"), { pointerType: "touch" });
    fireEvent.click(screen.getByText("action 9"));
    expect(mockRoots).toBe(1);
});
