/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";

/**
 * The favourites at the top of the home page.
 *
 * Each is a chip that opens its collection, with a star that takes it off. The
 * star was an icon inside the chip, itself a button: no tab stop and no name,
 * so a favourite could only be taken off here with a pointer.
 */
let favourites: [string[], (paths: string[]) => void];

jest.mock("@corabase/app", () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    useUserConfigurationPersistence: () => ({ favouritePaths: favourites[0], setFavouritePaths: favourites[1] })
}));
jest.mock("../../src/hooks/navigation/contexts/NavigationStateContext", () => ({
    useNavigationStateController: () => ({
        topLevelNavigation: {
            navigationEntries: ["posts", "authors"].map(slug => ({ slug, name: slug.toUpperCase(), url: `/c/${slug}` }))
        }
    })
}));

import { FavouritesView } from "../../src/components/HomePage/FavouritesView";

function Home() {
    favourites = useState(["posts", "authors"]);
    return <FavouritesView hidden={false}/>;
}

const show = () => render(<MemoryRouter>
    <Routes>
        <Route path="/" element={<Home/>}/>
        <Route path="/c/:slug" element={<div>opened</div>}/>
    </Routes>
</MemoryRouter>);

describe("a favourite's chip", () => {
    it("has a star of its own, which takes it off without opening it", () => {
        show();
        const [star] = screen.getAllByRole("button", { name: "remove_from_favourites" });
        expect(star.tabIndex).toBe(0);
        // Not inside another control: a button in a button is one stop too many, or none.
        expect(star.parentElement?.closest("a, button, [role=\"button\"]")).toBeNull();
        fireEvent.click(star);
        expect(screen.queryByText("POSTS")).toBeNull();
        expect(screen.getByText("AUTHORS")).toBeTruthy();
        expect(screen.queryByText("opened")).toBeNull();
    });

    it("opens its collection, as a link", () => {
        show();
        const link = screen.getByRole("link", { name: "POSTS" });
        expect(link.getAttribute("href")).toBe("/c/posts");
        fireEvent.click(link);
        expect(screen.getByText("opened")).toBeTruthy();
    });
});
