import React, { useCallback, useMemo } from "react";

import "@fontsource-variable/inter";
import "@fontsource-variable/instrument-sans";
import "@fontsource/jetbrains-mono";

import { Alert } from "@corabase/ui";
import { FirebaseAccessGate, FirebaseUserWrapper, CorabaseFirebaseApp } from "@corabase/firebase";
import { demoCollection } from "./collections/demo";
import { productsCollection } from "./collections/products";
import { blogCollection } from "./collections/blog";
import { usersCollection } from "./collections/users";
import { firebaseConfig, firebaseConfigured } from "./firebase_config";

// From the environment, not from this file. See ./firebase_config for why a
// live project's configuration does not belong in a public example.
export { firebaseConfig } from "./firebase_config";

function App() {

    // Use your own authentication logic here
    const myAccessGate: FirebaseAccessGate<FirebaseUserWrapper> = useCallback(async ({
                                                                                       user,
                                                                                       authController
                                                                                   }) => {

        const idTokenResult = await user?.firebaseUser?.getIdTokenResult();
        const userIsAdmin = idTokenResult?.claims.admin || user?.email?.endsWith("@corabase.dev");

        console.log("Allowing access to", user, userIsAdmin ? "(admin)" : "(not an admin)");

        // we allow access to every user in this case; return `userIsAdmin` to admit admins only
        return true;
    }, []);

    const collections = useMemo(() => [
        productsCollection,
        blogCollection,
        usersCollection,
        demoCollection
    ], []);

    if (!firebaseConfigured) {
        return <Alert color="info" role={null} className="max-w-xl">
            This example has no Firebase project yet. Copy <code>.env.example</code> to <code>.env</code> in{" "}
            <code>examples/firebase</code>, fill in your project&apos;s web config (Project settings → Your apps
            in the Firebase console), and start it again.
        </Alert>;
    }

    return <CorabaseFirebaseApp
        name={"My demo app"}
        collections={collections}
        firebaseConfig={firebaseConfig}
        accessGate={myAccessGate}
        signInOptions={["google.com", "password"]}
    />;
}

export default App;

