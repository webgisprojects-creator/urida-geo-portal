export const chainageCityConfig = {
    kanpur: {
        workspace: "Chainage",
        roadLayer: "Chainage:Kanpur_Chainage_Segments",
        chainageLayer: "Chainage:Kanpur_Chainage_Points",
        chainageStyle: "Kanpur_Chainage",
        roadIdField: "road_id",
        chainageField: "distance",
        chainageApi: "/api/chainage",
    },

    agra: {
        workspace: "Road_Network",
        roadLayer: "Road_Network:Agra_Chainage_Segments",
        chainageLayer: "Road_Network:Agra_Chainage_Points",
        chainageStyle: "Kanpur_Chainage",
        roadIdField: "road_id",
        chainageField: "distance",
        chainageApi: "/api/chainage",
    },

    ghaziabad: {
        workspace: "Road_Network",
        roadLayer: "Road_Network:Ghaziabad_Chainage_Segments",
        chainageLayer: "Road_Network:Ghaziabad_Chainage_Points",
        chainageStyle: "Kanpur_Chainage",
        roadIdField: "road_id",
        chainageField: "distance",
        chainageApi: "/api/chainage",
    }
    // jhansi: {
    //     roadLayer: "india:jhansi_roads",
    //     chainageLayer: "india:jhansi_chainage",
    //     roadIdField: "road_id",
    // },

    // 🔥 future cities just add here
};