add_executable(spark-tp4-rank main.cpp cmd.cpp serve.cpp)
target_link_libraries(spark-tp4-rank PRIVATE dsmodel)
