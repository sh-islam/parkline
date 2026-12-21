registerPlugin({
    name: "Parkline checkpoint", version: "1.0", licence: "MIT",
    authors: ["Parkline"], type: "local", targetApiVersion: 85,
    main: function () {
        if (network.mode !== "server") return;
        var listener = network.createListener();
        listener.on("connection", function (connection) {
            connection.on("data", function () {
                console.executeLegacy("save_park parkline-checkpoint");
                connection.end("saved\n");
            });
        });
        listener.listen(5912, "127.0.0.1");
    }
});

